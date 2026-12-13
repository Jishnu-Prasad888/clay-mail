package auth

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/zalando/go-keyring"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func reply(status int, body string) *http.Response {
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body)), Header: http.Header{}}
}

func service(get func(string, string) (string, error)) *Service {
	s := New("id.apps.googleusercontent.com")
	s.get = get
	return s
}

func stored(secrets map[string]string) func(string, string) (string, error) {
	return func(_, key string) (string, error) {
		if v, ok := secrets[key]; ok {
			return v, nil
		}
		return "", keyring.ErrNotFound
	}
}

func TestLockedKeyringHoldsNothingUp(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		unlocked := make(chan struct{})
		var reads atomic.Int32
		s := service(func(_, key string) (string, error) {
			reads.Add(1)
			<-unlocked
			return "secret", nil
		})
		var slow, done atomic.Bool
		s.Load(6*time.Second, func() { slow.Store(true) }, func(bool) { done.Store(true) })
		// Nobody is sent to the setup screen while the answer is open.
		if !s.Configuration().ClientSecretConfigured {
			t.Fatal("looks like there is no secret")
		}
		for range 3 {
			if err := s.EnsureConfigured(t.Context()); !errors.Is(err, ErrKeyringBusy) {
				t.Fatalf("got %v", err)
			}
		}
		if !slow.Load() || done.Load() || reads.Load() != 1 {
			t.Fatalf("slow %v, done %v, %d reads", slow.Load(), done.Load(), reads.Load())
		}
		close(unlocked)
		synctest.Wait()
		if err := s.EnsureConfigured(t.Context()); err != nil || !done.Load() || s.clientSecret != "secret" {
			t.Fatalf("after unlocking: %v, done %v", err, done.Load())
		}
	})
}

func TestKeyringErrorIsTriedAgain(t *testing.T) {
	fail := true
	s := service(func(string, string) (string, error) {
		if fail {
			return "", errors.New("prompt dismissed")
		}
		return "secret", nil
	})
	if err := s.EnsureConfigured(t.Context()); err == nil || !strings.Contains(err.Error(), "prompt dismissed") {
		t.Fatalf("got %v", err)
	}
	fail = false
	if err := s.EnsureConfigured(t.Context()); err != nil {
		t.Fatal(err)
	}
}

func TestMissingSecretAsksForSetup(t *testing.T) {
	s := service(stored(nil))
	if err := s.EnsureConfigured(t.Context()); err == nil || s.Configuration().ClientSecretConfigured {
		t.Fatalf("got %v", err)
	}
}

func TestAccessTokenRefreshesOnce(t *testing.T) {
	s := service(stored(map[string]string{clientSecretKey: "secret", "a1": "refresh"}))
	calls := 0
	s.http.Transport = roundTrip(func(r *http.Request) (*http.Response, error) {
		calls++
		body, _ := io.ReadAll(r.Body)
		form, _ := url.ParseQuery(string(body))
		if form.Get("refresh_token") != "refresh" || form.Get("client_secret") != "secret" || form.Get("grant_type") != "refresh_token" {
			t.Errorf("sent %v", form)
		}
		return reply(200, `{"access_token":"t1","expires_in":3600}`), nil
	})
	for range 3 {
		if token, err := s.AccessToken(t.Context(), "a1"); err != nil || token != "t1" {
			t.Fatalf("%q %v", token, err)
		}
	}
	if calls != 1 {
		t.Fatalf("%d refreshes", calls)
	}
	s.Invalidate("a1")
	if _, err := s.AccessToken(t.Context(), "a1"); err != nil || calls != 2 {
		t.Fatalf("%d refreshes, %v", calls, err)
	}
}

// Only Google or an empty keyring ends a sign-in, not a keyring that is locked
// or a network that is down.
func TestWhatEndsASignIn(t *testing.T) {
	both := map[string]string{clientSecretKey: "secret", "a1": "refresh"}
	for name, c := range map[string]struct {
		get    func(string, string) (string, error)
		answer func(*http.Request) (*http.Response, error)
		ends   bool
	}{
		"revoked":  {stored(both), func(*http.Request) (*http.Response, error) { return reply(400, `{"error":"invalid_grant"}`), nil }, true},
		"no token": {stored(map[string]string{clientSecretKey: "secret"}), nil, true},
		"offline":  {stored(both), func(*http.Request) (*http.Response, error) { return nil, errors.New("dial tcp") }, false},
		"google":   {stored(both), func(*http.Request) (*http.Response, error) { return reply(503, ""), nil }, false},
		"locked": {func(_, key string) (string, error) {
			if key == clientSecretKey {
				return "secret", nil
			}
			return "", errors.New("locked")
		}, nil, false},
	} {
		s := service(c.get)
		s.http.Transport = roundTrip(c.answer)
		ended := false
		s.OnRevoked = func(string) { ended = true }
		if _, err := s.AccessToken(t.Context(), "a1"); err == nil || ended != c.ends {
			t.Errorf("%s: ended %v, %v", name, ended, err)
		}
	}
}

func TestCancelledRequestDoesNotWaitForTheKeyring(t *testing.T) {
	s := service(func(string, string) (string, error) { select {} })
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := s.EnsureConfigured(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("got %v", err)
	}
}
