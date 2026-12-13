package auth

import (
	"context"
	"errors"
	"time"

	"github.com/zalando/go-keyring"
)

// ErrKeyringBusy means the keyring hasn't answered yet: its service is still
// starting, or it waits for the user to unlock it.
var ErrKeyringBusy = errors.New("The system keyring isn't answering, so Clay Mail can't reach Gmail. If it asks for a password, unlock it.")

// keyringWait is how long a request waits for the keyring.
const keyringWait = 10 * time.Second

// lookup is a keyring read in progress. The keyring offers no way to give up on
// one, so later callers join it: each new read could ask for the password again.
type lookup struct {
	done  chan struct{}
	value string
	err   error
}

// read gets a secret from the keyring. It waits no longer than wait, or for as
// long as it takes when that is 0.
func (s *Service) read(ctx context.Context, key string, wait time.Duration) (string, error) {
	s.lookupMu.Lock()
	l := s.lookups[key]
	if l == nil {
		l = &lookup{done: make(chan struct{})}
		s.lookups[key] = l
		go func() {
			l.value, l.err = s.get(keyringService, key)
			s.lookupMu.Lock()
			delete(s.lookups, key)
			s.lookupMu.Unlock()
			close(l.done)
		}()
	}
	s.lookupMu.Unlock()
	var late <-chan time.Time
	if wait > 0 {
		timer := time.NewTimer(wait)
		defer timer.Stop()
		late = timer.C
	}
	select {
	case <-l.done:
	case <-late:
		return "", ErrKeyringBusy
	case <-ctx.Done():
		return "", ctx.Err()
	}
	if l.err != nil && !errors.Is(l.err, keyring.ErrNotFound) {
		return "", keyringError(l.err)
	}
	return l.value, l.err
}

// loadSecret reads the client secret, unless that was done already.
func (s *Service) loadSecret(ctx context.Context, wait time.Duration) error {
	s.mu.RLock()
	known := s.secretKnown
	s.mu.RUnlock()
	if known {
		return nil
	}
	secret, err := s.read(ctx, clientSecretKey, wait)
	if err != nil && !errors.Is(err, keyring.ErrNotFound) {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.secretKnown { // the user may have entered another one meanwhile
		s.clientSecret, s.secretKnown = secret, true
	}
	return nil
}

// Load reads the client secret in the background, so the app can open before
// the keyring answers. It calls slow when that takes longer than after, and
// done in the end, with whether slow was called.
func (s *Service) Load(after time.Duration, slow func(), done func(wasSlow bool)) {
	go func() {
		result := make(chan struct{})
		go func() {
			_ = s.loadSecret(context.Background(), 0) // tried again when needed
			close(result)
		}()
		wasSlow := false
		timer := time.NewTimer(after)
		defer timer.Stop()
		select {
		case <-result:
		case <-timer.C:
			wasSlow = true
			slow()
			<-result
		}
		done(wasSlow)
	}()
}
