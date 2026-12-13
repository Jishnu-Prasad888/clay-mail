// Package auth runs Google's installed-app OAuth flow (system browser, PKCE,
// loopback redirect) and keeps refresh tokens in the OS keyring.
package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/zalando/go-keyring"

	"github.com/Jishnu-Prasad888/clay-mail/internal/google"
	"github.com/Jishnu-Prasad888/clay-mail/internal/model"
)

const (
	authURL     = "https://accounts.google.com/o/oauth2/v2/auth"
	tokenURL    = "https://oauth2.googleapis.com/token"
	userinfoURL = "https://openidconnect.googleapis.com/v1/userinfo"
	revokeURL   = "https://oauth2.googleapis.com/revoke"

	// GmailScope is full mailbox access; it is the only scope that allows
	// "Delete forever". Everything else would work with gmail.modify.
	GmailScope = "https://mail.google.com/"
	scopes     = "openid email profile " + GmailScope

	keyringService  = "app.claymail.desktop.google-oauth"
	clientSecretKey = "oauth-client-secret"

	signInTimeout = 10 * time.Minute
)

// ErrCancelled is returned when the user cancels a sign-in.
var ErrCancelled = errors.New("sign-in was cancelled")

type accessToken struct {
	value   string
	expires time.Time
}

type Service struct {
	mu           sync.RWMutex
	clientID     string
	clientSecret string
	secretKnown  bool // clientSecret is what the keyring has, even if nothing

	get      func(service, key string) (string, error) // keyring.Get
	lookupMu sync.Mutex
	lookups  map[string]*lookup

	tokenMu   sync.Mutex
	tokens    map[string]accessToken
	refreshMu map[string]*sync.Mutex

	http *http.Client

	// OnRevoked is called when Google rejects an account's refresh token.
	OnRevoked func(accountID string)
}

// New doesn't touch the keyring, which can take as long as the user needs to
// unlock it; see Load.
func New(clientID string) *Service {
	return &Service{
		get:       keyring.Get,
		lookups:   map[string]*lookup{},
		clientID:  strings.TrimSpace(clientID),
		tokens:    map[string]accessToken{},
		refreshMu: map[string]*sync.Mutex{},
		http:      &http.Client{Timeout: 30 * time.Second},
	}
}

func (s *Service) Configuration() model.OAuthConfiguration {
	s.mu.RLock()
	defer s.mu.RUnlock()
	// Until the keyring answers, a client ID suggests there is a secret too.
	configured := s.clientSecret != "" || (!s.secretKnown && s.clientID != "")
	return model.OAuthConfiguration{ClientID: s.clientID, ClientSecretConfigured: configured}
}

func (s *Service) credentials(ctx context.Context) (string, string, error) {
	s.mu.RLock()
	id := s.clientID
	s.mu.RUnlock()
	if id == "" {
		return "", "", model.Invalid("Add your Google OAuth client ID in Settings → Google accounts first")
	}
	if err := s.loadSecret(ctx, keyringWait); err != nil {
		return "", "", err
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.clientSecret == "" {
		return "", "", model.Invalid("Add your Google OAuth client secret in Settings → Google accounts first")
	}
	return s.clientID, s.clientSecret, nil
}

func (s *Service) EnsureConfigured(ctx context.Context) error {
	_, _, err := s.credentials(ctx)
	return err
}

func (s *Service) SetClientID(id string) {
	id = strings.TrimSpace(id)
	s.mu.Lock()
	changed := s.clientID != id
	s.clientID = id
	s.mu.Unlock()
	if changed {
		s.clearTokens()
	}
}

func (s *Service) SetClientSecret(secret string) error {
	secret = strings.TrimSpace(secret)
	if secret == "" {
		return model.Invalid("The client secret can't be empty")
	}
	if err := keyring.Set(keyringService, clientSecretKey, secret); err != nil {
		return keyringError(err)
	}
	s.mu.Lock()
	s.clientSecret, s.secretKnown = secret, true
	s.mu.Unlock()
	s.clearTokens()
	return nil
}

func (s *Service) clearTokens() {
	s.tokenMu.Lock()
	s.tokens = map[string]accessToken{}
	s.tokenMu.Unlock()
}

func keyringError(err error) error {
	return fmt.Errorf("couldn't use the system keyring (is GNOME Keyring or KeePassXC's Secret Service running?): %w", err)
}

// ---- Sign-in ----------------------------------------------------------------

type Progress func(model.AuthProgress)

type Options struct {
	LoginHint string
	OpenURL   func(string) error
	// Focus brings the app back to the front once the browser step is done.
	Focus func()
}

type tokenResponse struct {
	AccessToken  string `json:"access_token"`
	ExpiresIn    int64  `json:"expires_in"`
	RefreshToken string `json:"refresh_token"`
	Scope        string `json:"scope"`
}

type callback struct {
	code, state, err string
}

// Authorize runs the browser sign-in. It returns ErrCancelled if ctx is
// cancelled.
func (s *Service) Authorize(ctx context.Context, opts Options, progress Progress) (model.Account, error) {
	clientID, clientSecret, err := s.credentials(ctx)
	if err != nil {
		return model.Account{}, err
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return model.Account{}, fmt.Errorf("couldn't start the sign-in listener: %w", err)
	}
	redirect := fmt.Sprintf("http://127.0.0.1:%d/oauth/callback", listener.Addr().(*net.TCPAddr).Port)
	verifier := randomURLSafe(64)
	sum := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(sum[:])
	state := randomURLSafe(32)

	q := url.Values{
		"client_id":              {clientID},
		"redirect_uri":           {redirect},
		"response_type":          {"code"},
		"scope":                  {scopes},
		"state":                  {state},
		"code_challenge":         {challenge},
		"code_challenge_method":  {"S256"},
		"access_type":            {"offline"},
		"include_granted_scopes": {"true"},
		// consent guarantees a refresh token; select_account lets the user
		// pick which Google account to add.
		"prompt": {"consent select_account"},
	}
	if opts.LoginHint != "" {
		q.Set("login_hint", opts.LoginHint)
	}
	link := authURL + "?" + q.Encode()

	results := make(chan callback, 1)
	server := &http.Server{
		ReadHeaderTimeout: 10 * time.Second,
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/oauth/callback" {
				// Browsers also ask for /favicon.ico; that must not end the flow.
				http.NotFound(w, r)
				return
			}
			params := r.URL.Query()
			if params.Get("state") != state {
				writePage(w, false, "This sign-in link has expired. Go back to Clay Mail and try again.")
				return
			}
			cb := callback{code: params.Get("code"), state: params.Get("state"), err: params.Get("error")}
			if cb.err != "" {
				writePage(w, false, friendlyOAuthError(cb.err))
			} else {
				writePage(w, true, "")
			}
			select {
			case results <- cb:
			default:
			}
		}),
	}
	go server.Serve(listener)
	defer func() {
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		server.Shutdown(shutdownCtx)
	}()

	progress(model.AuthProgress{Stage: "browser", URL: link})
	if opts.OpenURL != nil {
		if err := opts.OpenURL(link); err != nil {
			// The UI shows the link so the user can open it by hand.
			progress(model.AuthProgress{Stage: "browser", URL: link, Message: "Your browser didn't open automatically. Copy the link below into your browser."})
		}
	}

	timeout := time.NewTimer(signInTimeout)
	defer timeout.Stop()
	var cb callback
	select {
	case cb = <-results:
	case <-ctx.Done():
		return model.Account{}, ErrCancelled
	case <-timeout.C:
		return model.Account{}, model.Invalid("Sign-in timed out. Try again when you're ready.")
	}
	if opts.Focus != nil {
		opts.Focus()
	}
	if cb.err != "" {
		if cb.err == "access_denied" {
			return model.Account{}, ErrCancelled
		}
		return model.Account{}, model.Invalid("%s", friendlyOAuthError(cb.err))
	}
	if cb.code == "" {
		return model.Account{}, model.Invalid("Google didn't send an authorization code. Try again.")
	}

	progress(model.AuthProgress{Stage: "exchanging"})
	tokens, err := s.postToken(ctx, url.Values{
		"client_id":     {clientID},
		"client_secret": {clientSecret},
		"code":          {cb.code},
		"code_verifier": {verifier},
		"redirect_uri":  {redirect},
		"grant_type":    {"authorization_code"},
	}, "Couldn't finish signing in")
	if err != nil {
		return model.Account{}, err
	}
	if tokens.Scope != "" && !hasScope(tokens.Scope, GmailScope) {
		return model.Account{}, model.Invalid("Clay Mail needs permission to read, send and organise your mail. Sign in again and tick the Gmail box.")
	}

	progress(model.AuthProgress{Stage: "profile"})
	user, err := s.userInfo(ctx, tokens.AccessToken)
	if err != nil {
		return model.Account{}, err
	}
	if tokens.RefreshToken != "" {
		if err := keyring.Set(keyringService, user.Sub, tokens.RefreshToken); err != nil {
			return model.Account{}, keyringError(err)
		}
	} else if _, err := s.read(ctx, user.Sub, keyringWait); errors.Is(err, ErrKeyringBusy) {
		return model.Account{}, err
	} else if err != nil {
		return model.Account{}, model.Invalid("Google didn't grant offline access. Remove Clay Mail at myaccount.google.com/permissions, then sign in again.")
	}
	s.cache(user.Sub, tokens)
	return model.Account{ID: user.Sub, Email: user.Email, DisplayName: user.Name, AvatarURL: user.Picture, Connected: true}, nil
}

func hasScope(granted, want string) bool {
	for _, s := range strings.Fields(granted) {
		if s == want {
			return true
		}
	}
	return false
}

type userInfo struct {
	Sub     string `json:"sub"`
	Email   string `json:"email"`
	Name    string `json:"name"`
	Picture string `json:"picture"`
}

func (s *Service) userInfo(ctx context.Context, token string) (userInfo, error) {
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, userinfoURL, nil)
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := s.http.Do(req)
	if err != nil {
		return userInfo{}, &google.APIError{Message: "Can't reach Google. Check your connection.", Reason: "networkError"}
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return userInfo{}, fmt.Errorf("couldn't read your Google profile (HTTP %d)", resp.StatusCode)
	}
	var u userInfo
	if err := json.NewDecoder(resp.Body).Decode(&u); err != nil || u.Sub == "" {
		return userInfo{}, errors.New("Google returned an incomplete profile")
	}
	if u.Name == "" {
		u.Name = u.Email
	}
	return u, nil
}

func (s *Service) postToken(ctx context.Context, form url.Values, context_ string) (tokenResponse, error) {
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, tokenURL, strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := s.http.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return tokenResponse{}, ctx.Err()
		}
		return tokenResponse{}, &google.APIError{Message: "Can't reach Google. Check your connection.", Reason: "networkError"}
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode != http.StatusOK {
		var e struct {
			Error       string `json:"error"`
			Description string `json:"error_description"`
		}
		_ = json.Unmarshal(body, &e)
		apiErr := &google.APIError{Status: resp.StatusCode, Reason: e.Error, Message: context_ + ": " + oauthErrorText(e.Error, e.Description, resp.StatusCode)}
		if resp.StatusCode >= 500 {
			apiErr.Reason = "backendError"
		}
		return tokenResponse{}, apiErr
	}
	var t tokenResponse
	if err := json.Unmarshal(body, &t); err != nil || t.AccessToken == "" {
		return tokenResponse{}, errors.New(context_ + ": Google returned an invalid token response")
	}
	return t, nil
}

func oauthErrorText(code, description string, status int) string {
	switch code {
	case "invalid_client":
		return "Google doesn't recognise the client ID and secret. Check them in Settings → Google accounts."
	case "invalid_grant":
		return "Google no longer accepts this sign-in. Reconnect the account."
	case "unauthorized_client":
		return "This OAuth client isn't allowed to do this. Make sure it is a Desktop app client."
	}
	switch {
	case code != "" && description != "":
		return code + ": " + description
	case code != "":
		return code
	case description != "":
		return description
	}
	return http.StatusText(status)
}

func friendlyOAuthError(code string) string {
	switch code {
	case "access_denied":
		return "You cancelled the sign-in. You can close this tab."
	case "admin_policy_enforced":
		return "Your organization doesn't allow this app. Ask your administrator."
	case "org_internal":
		return "This OAuth client only allows accounts from its own organization."
	default:
		return "Google couldn't complete the sign-in (" + code + "). Go back to Clay Mail and try again."
	}
}

// ---- Tokens -----------------------------------------------------------------

func (s *Service) cache(accountID string, t tokenResponse) {
	expires := t.ExpiresIn
	if expires < 60 {
		expires = 60
	}
	s.tokenMu.Lock()
	s.tokens[accountID] = accessToken{value: t.AccessToken, expires: time.Now().Add(time.Duration(expires) * time.Second)}
	s.tokenMu.Unlock()
}

func (s *Service) accountLock(accountID string) *sync.Mutex {
	s.tokenMu.Lock()
	defer s.tokenMu.Unlock()
	mu, ok := s.refreshMu[accountID]
	if !ok {
		mu = &sync.Mutex{}
		s.refreshMu[accountID] = mu
	}
	return mu
}

func (s *Service) cached(accountID string) (string, bool) {
	s.tokenMu.Lock()
	defer s.tokenMu.Unlock()
	t, ok := s.tokens[accountID]
	if ok && time.Until(t.expires) > 90*time.Second {
		return t.value, true
	}
	return "", false
}

// AccessToken returns a valid access token, refreshing it at most once at a
// time per account even when many requests need one concurrently.
func (s *Service) AccessToken(ctx context.Context, accountID string) (string, error) {
	if v, ok := s.cached(accountID); ok {
		return v, nil
	}
	mu := s.accountLock(accountID)
	mu.Lock()
	defer mu.Unlock()
	if v, ok := s.cached(accountID); ok {
		return v, nil
	}
	clientID, clientSecret, err := s.credentials(ctx)
	if err != nil {
		return "", err
	}
	refresh, err := s.read(ctx, accountID, keyringWait)
	if errors.Is(err, keyring.ErrNotFound) {
		if s.OnRevoked != nil {
			s.OnRevoked(accountID)
		}
		return "", &google.APIError{Status: http.StatusUnauthorized, Reason: "invalid_grant", Message: "This account needs to be reconnected"}
	} else if err != nil {
		return "", err
	}
	t, err := s.postToken(ctx, url.Values{
		"client_id":     {clientID},
		"client_secret": {clientSecret},
		"refresh_token": {refresh},
		"grant_type":    {"refresh_token"},
	}, "Couldn't refresh Google access")
	if err != nil {
		if api, ok := google.AsAPIError(err); ok && api.AuthRevoked() && s.OnRevoked != nil {
			s.OnRevoked(accountID)
		}
		return "", err
	}
	s.cache(accountID, t)
	return t.AccessToken, nil
}

func (s *Service) Invalidate(accountID string) {
	s.tokenMu.Lock()
	delete(s.tokens, accountID)
	s.tokenMu.Unlock()
}

// Revoke tells Google to forget the grant and deletes the stored token.
func (s *Service) Revoke(ctx context.Context, accountID string) error {
	if token, err := s.read(ctx, accountID, keyringWait); err == nil {
		ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		req, _ := http.NewRequestWithContext(ctx, http.MethodPost, revokeURL, strings.NewReader(url.Values{"token": {token}}.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		if resp, err := s.http.Do(req); err == nil {
			resp.Body.Close()
		}
	}
	if err := keyring.Delete(keyringService, accountID); err != nil && !errors.Is(err, keyring.ErrNotFound) {
		return keyringError(err)
	}
	s.Invalidate(accountID)
	return nil
}

func randomURLSafe(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(b)
}
