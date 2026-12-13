// Package google is a small Google REST client with token refresh, retries
// and error classification.
package google

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/Jishnu-Prasad888/clay-mail/internal/model"
)

// GmailAPI is the base of the signed-in user's Gmail resources.
const GmailAPI = "https://gmail.googleapis.com/gmail/v1/users/me/"

// APIError is an HTTP failure from Google, or a local failure dressed as one.
type APIError struct {
	Status  int
	Message string
	Reason  string
}

func (e *APIError) Error() string {
	if e.Status == 0 {
		return e.Message
	}
	return fmt.Sprintf("HTTP %d: %s", e.Status, e.Message)
}

func (e *APIError) Transient() bool {
	switch e.Reason {
	case "rateLimitExceeded", "userRateLimitExceeded", "backendError", "networkError":
		return true
	}
	return e.Status == http.StatusTooManyRequests || e.Status >= 500
}

// Refused reports a rate limit: Google turned the request away unprocessed.
func (e *APIError) Refused() bool {
	return e.Status == http.StatusTooManyRequests || e.Reason == "rateLimitExceeded" || e.Reason == "userRateLimitExceeded"
}

func (e *APIError) Gone() bool     { return e.Status == http.StatusGone }
func (e *APIError) NotFound() bool { return e.Status == http.StatusNotFound }
func (e *APIError) Conflict() bool {
	return e.Status == http.StatusConflict || e.Status == http.StatusPreconditionFailed
}
func (e *APIError) Offline() bool { return e.Reason == "networkError" }
func (e *APIError) AuthRevoked() bool {
	return e.Reason == "invalid_grant"
}

// AsAPIError extracts an *APIError from err.
func AsAPIError(err error) (*APIError, bool) {
	var api *APIError
	ok := errors.As(err, &api)
	return api, ok
}

// TokenSource returns access tokens for an account.
type TokenSource interface {
	AccessToken(ctx context.Context, accountID string) (string, error)
	Invalidate(accountID string)
}

type Client struct {
	tokens TokenSource
	http   *http.Client
}

func New(tokens TokenSource) *Client {
	return &Client{tokens: tokens, http: &http.Client{Timeout: 45 * time.Second}}
}

// URL joins escaped path segments onto base and adds query values.
func URL(base string, query url.Values, segments ...string) string {
	escaped := make([]string, len(segments))
	for i, s := range segments {
		escaped[i] = url.PathEscape(s)
	}
	u := base + strings.Join(escaped, "/")
	if len(query) > 0 {
		u += "?" + query.Encode()
	}
	return u
}

// Get fetches a JSON resource.
func (c *Client) Get(ctx context.Context, accountID, rawURL string) (model.JSON, error) {
	v, err := c.Do(ctx, accountID, http.MethodGet, rawURL, nil, "")
	if err != nil {
		return nil, err
	}
	if v == nil {
		return nil, &APIError{Status: http.StatusNoContent, Message: "Google returned an empty response"}
	}
	return v, nil
}

// Do sends a request and decodes the JSON response (nil for 204). Requests
// that are not idempotent are only retried when the failure happened before
// Google could have processed them, so a retried insert never duplicates.
func (c *Client) Do(ctx context.Context, accountID, method, rawURL string, body any, ifMatch string) (model.JSON, error) {
	var payload []byte
	if body != nil {
		var err error
		if payload, err = json.Marshal(body); err != nil {
			return nil, err
		}
	}
	idempotent := method == http.MethodGet || method == http.MethodPut || method == http.MethodDelete || ifMatch != ""
	refreshed := false
	var lastErr error
	for attempt := 0; attempt < 4; attempt++ {
		if attempt > 0 {
			backoff := time.Duration(1<<(attempt-1))*time.Second + time.Duration(rand.IntN(400))*time.Millisecond
			select {
			case <-time.After(backoff):
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
		token, err := c.tokens.AccessToken(ctx, accountID)
		if err != nil {
			return nil, err
		}
		var reader io.Reader
		if payload != nil {
			reader = bytes.NewReader(payload)
		}
		req, err := http.NewRequestWithContext(ctx, method, rawURL, reader)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Accept", "application/json")
		if payload != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if ifMatch != "" {
			req.Header.Set("If-Match", ifMatch)
		}
		resp, err := c.http.Do(req)
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			lastErr = &APIError{Message: "Can't reach Google. Check your connection.", Reason: "networkError"}
			if idempotent || isDialError(err) {
				continue
			}
			return nil, lastErr
		}
		data, readErr := io.ReadAll(io.LimitReader(resp.Body, 64<<20))
		resp.Body.Close()
		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			if readErr != nil {
				return nil, &APIError{Message: "Google's response was cut off", Reason: "networkError"}
			}
			if resp.StatusCode == http.StatusNoContent || len(bytes.TrimSpace(data)) == 0 {
				return nil, nil
			}
			var out model.JSON
			if err := json.Unmarshal(data, &out); err != nil {
				return nil, fmt.Errorf("Google returned invalid JSON: %w", err)
			}
			return out, nil
		}
		apiErr := classify(resp.StatusCode, data)
		if resp.StatusCode == http.StatusUnauthorized && !refreshed {
			refreshed = true
			c.tokens.Invalidate(accountID)
			attempt-- // a token refresh is not a retry
			continue
		}
		lastErr = apiErr
		if apiErr.Transient() && attempt < 3 && (idempotent || apiErr.Refused()) {
			continue
		}
		return nil, apiErr
	}
	return nil, lastErr
}

func isDialError(err error) bool {
	msg := err.Error()
	return strings.Contains(msg, "dial tcp") || strings.Contains(msg, "no such host") || strings.Contains(msg, "connection refused")
}

func classify(status int, body []byte) *APIError {
	var parsed struct {
		Error struct {
			Message string `json:"message"`
			Errors  []struct {
				Reason string `json:"reason"`
			} `json:"errors"`
		} `json:"error"`
	}
	_ = json.Unmarshal(body, &parsed)
	e := &APIError{Status: status, Message: parsed.Error.Message}
	if len(parsed.Error.Errors) > 0 {
		e.Reason = parsed.Error.Errors[0].Reason
	}
	if e.Message == "" {
		e.Message = http.StatusText(status)
		if e.Message == "" {
			e.Message = "Google API request failed"
		}
	}
	return e
}

// Pages follows nextPageToken links and returns all items plus the final
// nextSyncToken.
func (c *Client) Pages(ctx context.Context, accountID, base string, query url.Values, segments ...string) ([]model.JSON, string, error) {
	var items []model.JSON
	q := url.Values{}
	for k, v := range query {
		q[k] = v
	}
	for {
		resp, err := c.Get(ctx, accountID, URL(base, q, segments...))
		if err != nil {
			return nil, "", err
		}
		for _, it := range model.Arr(resp, "items") {
			if m, ok := it.(map[string]any); ok {
				items = append(items, m)
			}
		}
		next := model.Str(resp, "nextPageToken")
		if next == "" {
			return items, model.Str(resp, "nextSyncToken"), nil
		}
		q.Set("pageToken", next)
	}
}
