package auth

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/zalando/go-keyring"

	"github.com/Jishnu-Prasad888/clay-mail/internal/model"
)

// fakeGoogle answers the token, profile and revoke requests.
type fakeGoogle struct {
	token   map[string]any
	status  int
	asked   url.Values // the last token request
	revoked string
}

func (g *fakeGoogle) RoundTrip(r *http.Request) (*http.Response, error) {
	form := func() url.Values {
		body, _ := io.ReadAll(r.Body)
		v, _ := url.ParseQuery(string(body))
		return v
	}
	switch r.URL.String() {
	case tokenURL:
		g.asked = form()
		body, _ := json.Marshal(g.token)
		return reply(g.status, string(body)), nil
	case userinfoURL:
		if r.Header.Get("Authorization") != "Bearer access" {
			return reply(401, ""), nil
		}
		return reply(200, `{"sub":"u1","email":"me@example.com"}`), nil
	case revokeURL:
		g.revoked = form().Get("token")
		return reply(200, ""), nil
	}
	return nil, errors.New("unexpected request to " + r.URL.String())
}

// signInService has a working client, an in-memory keyring and a Google that
// grants everything.
func signInService(t *testing.T) (*Service, *fakeGoogle) {
	t.Helper()
	keyring.MockInit()
	s := New("id.apps.googleusercontent.com")
	if err := s.SetClientSecret("secret"); err != nil {
		t.Fatal(err)
	}
	g := &fakeGoogle{status: 200, token: map[string]any{
		"access_token": "access", "refresh_token": "refresh", "expires_in": 3600, "scope": "openid " + GmailScope,
	}}
	s.http.Transport = g
	return s, g
}

// visit opens a page of the sign-in listener like the browser would.
func visit(t *testing.T, redirect, path string, q url.Values) (int, string) {
	t.Helper()
	u, err := url.Parse(redirect)
	if err != nil {
		t.Fatal(err)
	}
	u.Path, u.RawQuery = path, q.Encode()
	resp, err := http.Get(u.String())
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(body)
}

// signIn runs a sign-in in which the browser comes back with answer.
func signIn(t *testing.T, s *Service, answer url.Values) (model.Account, url.Values, error) {
	t.Helper()
	var sent url.Values
	account, err := s.Authorize(t.Context(), Options{LoginHint: "me@example.com", OpenURL: func(link string) error {
		u, err := url.Parse(link)
		if err != nil {
			t.Fatal(err)
		}
		sent = u.Query()
		answer.Set("state", sent.Get("state"))
		visit(t, sent.Get("redirect_uri"), "/oauth/callback", answer)
		return nil
	}}, func(model.AuthProgress) {})
	return account, sent, err
}

func TestSignIn(t *testing.T) {
	s, g := signInService(t)
	account, sent, err := signIn(t, s, url.Values{"code": {"code1"}})
	if err != nil {
		t.Fatal(err)
	}
	if account.ID != "u1" || account.Email != "me@example.com" || account.DisplayName != "me@example.com" || !account.Connected {
		t.Errorf("account %+v", account)
	}
	if !strings.HasPrefix(sent.Get("redirect_uri"), "http://127.0.0.1:") || sent.Get("login_hint") != "me@example.com" ||
		sent.Get("code_challenge_method") != "S256" || !hasScope(sent.Get("scope"), GmailScope) {
		t.Errorf("link asks %v", sent)
	}
	sum := sha256.Sum256([]byte(g.asked.Get("code_verifier")))
	if base64.RawURLEncoding.EncodeToString(sum[:]) != sent.Get("code_challenge") {
		t.Error("the verifier doesn't match the challenge")
	}
	if g.asked.Get("code") != "code1" || g.asked.Get("redirect_uri") != sent.Get("redirect_uri") || g.asked.Get("client_secret") != "secret" {
		t.Errorf("exchanged %v", g.asked)
	}
	if token, err := keyring.Get(keyringService, "u1"); err != nil || token != "refresh" {
		t.Errorf("stored %q %v", token, err)
	}
	// The listener is gone, and the access token is used as it is.
	if resp, err := http.Get(sent.Get("redirect_uri")); err == nil {
		resp.Body.Close()
		t.Error("still listening")
	}
	g.asked = nil
	if token, err := s.AccessToken(t.Context(), "u1"); err != nil || token != "access" || g.asked != nil {
		t.Errorf("%q %v, asked %v", token, err, g.asked)
	}
}

// Other pages and answers to another sign-in must not end this one.
func TestSignInIgnoresStrangers(t *testing.T) {
	s, g := signInService(t)
	_, err := s.Authorize(t.Context(), Options{OpenURL: func(link string) error {
		u, _ := url.Parse(link)
		redirect, state := u.Query().Get("redirect_uri"), u.Query().Get("state")
		if status, _ := visit(t, redirect, "/favicon.ico", nil); status != 404 {
			t.Errorf("favicon: %d", status)
		}
		for _, q := range []url.Values{{"code": {"evil"}}, {"code": {"evil"}, "state": {"guess"}}, {"error": {"access_denied"}, "state": {""}}} {
			if _, page := visit(t, redirect, "/oauth/callback", q); !strings.Contains(page, "expired") {
				t.Errorf("%v was answered with %s", q, page)
			}
		}
		visit(t, redirect, "/oauth/callback", url.Values{"code": {"good"}, "state": {state}})
		return nil
	}}, func(model.AuthProgress) {})
	if err != nil || g.asked.Get("code") != "good" {
		t.Fatalf("exchanged %v, %v", g.asked, err)
	}
}

func TestSignInThatFails(t *testing.T) {
	ok := url.Values{"code": {"code1"}}
	for name, c := range map[string]struct {
		answer url.Values
		change func(*fakeGoogle)
		want   string
	}{
		"declined":         {url.Values{"error": {"access_denied"}}, nil, ErrCancelled.Error()},
		"blocked":          {url.Values{"error": {"admin_policy_enforced"}}, nil, "Ask your administrator"},
		"no code":          {url.Values{}, nil, "authorization code"},
		"Gmail not ticked": {ok, func(g *fakeGoogle) { g.token["scope"] = "openid email" }, "tick the Gmail box"},
		"no refresh token": {ok, func(g *fakeGoogle) { delete(g.token, "refresh_token") }, "offline access"},
		"wrong secret":     {ok, func(g *fakeGoogle) { g.status, g.token = 401, map[string]any{"error": "invalid_client"} }, "client ID and secret"},
		"no access token":  {ok, func(g *fakeGoogle) { g.token = map[string]any{} }, "invalid token response"},
	} {
		t.Run(name, func(t *testing.T) {
			s, g := signInService(t)
			if c.change != nil {
				c.change(g)
			}
			_, _, err := signIn(t, s, c.answer)
			if err == nil || !strings.Contains(err.Error(), c.want) {
				t.Errorf("got %v", err)
			}
			if _, err := keyring.Get(keyringService, "u1"); !errors.Is(err, keyring.ErrNotFound) {
				t.Errorf("something was stored: %v", err)
			}
		})
	}
}

// Google leaves the refresh token out when it gave one before.
func TestSignInAgainKeepsTheStoredToken(t *testing.T) {
	s, g := signInService(t)
	_ = keyring.Set(keyringService, "u1", "before")
	delete(g.token, "refresh_token")
	if _, _, err := signIn(t, s, url.Values{"code": {"code1"}}); err != nil {
		t.Fatal(err)
	}
	if token, _ := keyring.Get(keyringService, "u1"); token != "before" {
		t.Fatalf("stored %q", token)
	}
}

func TestSignInWithoutABrowserShowsTheLink(t *testing.T) {
	s, _ := signInService(t)
	ctx, cancel := context.WithCancel(t.Context())
	var last model.AuthProgress
	_, err := s.Authorize(ctx, Options{OpenURL: func(string) error { return errors.New("no browser") }}, func(p model.AuthProgress) {
		last = p
		if p.Message != "" {
			cancel()
		}
	})
	if !errors.Is(err, ErrCancelled) || last.Message == "" || !strings.HasPrefix(last.URL, authURL) {
		t.Fatalf("%v %+v", err, last)
	}
}

func TestRevokeForgetsTheAccount(t *testing.T) {
	s, g := signInService(t)
	if _, _, err := signIn(t, s, url.Values{"code": {"code1"}}); err != nil {
		t.Fatal(err)
	}
	for range 2 { // again is fine
		if err := s.Revoke(t.Context(), "u1"); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := keyring.Get(keyringService, "u1"); !errors.Is(err, keyring.ErrNotFound) || g.revoked != "refresh" {
		t.Fatalf("revoked %q, keyring says %v", g.revoked, err)
	}
	if _, ok := s.cached("u1"); ok {
		t.Fatal("the access token is still used")
	}
}

func TestRequestsShareOneRefresh(t *testing.T) {
	s := service(stored(map[string]string{clientSecretKey: "secret", "a1": "refresh"}))
	var calls atomic.Int32
	s.http.Transport = roundTrip(func(*http.Request) (*http.Response, error) {
		calls.Add(1)
		time.Sleep(20 * time.Millisecond)
		return reply(200, `{"access_token":"t1","expires_in":3600}`), nil
	})
	var wg sync.WaitGroup
	for range 10 {
		wg.Go(func() {
			if token, err := s.AccessToken(t.Context(), "a1"); err != nil || token != "t1" {
				t.Errorf("%q %v", token, err)
			}
		})
	}
	wg.Wait()
	if calls.Load() != 1 {
		t.Fatalf("%d refreshes", calls.Load())
	}
}
