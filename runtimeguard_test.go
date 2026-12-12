package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestGuardRuntime(t *testing.T) {
	reached := false
	h := guardRuntime(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reached = true
	}))
	cases := []struct {
		name    string
		method  string
		path    string
		headers map[string]string
		allowed bool
	}{
		{"navigation to a runtime call", "GET", "/wails/runtime?object=0&method=1&args=%5B%5D", map[string]string{"x-wails-window-id": "1"}, false},
		{"runtime fetch", "POST", "/wails/runtime", map[string]string{"x-wails-client-id": "abc"}, true},
		{"stream without session", "GET", "/wails/stream/poll", nil, false},
		{"stream poll", "GET", "/wails/stream/poll", map[string]string{"x-wails-stream-session": "s"}, true},
		{"assets", "GET", "/index.html", nil, true},
		{"runtime script", "GET", "/wails/runtime.js", nil, true},
	}
	for _, c := range cases {
		reached = false
		req := httptest.NewRequest(c.method, c.path, nil)
		for k, v := range c.headers {
			req.Header.Set(k, v)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if reached != c.allowed {
			t.Errorf("%s: reached=%v, want %v (status %d)", c.name, reached, c.allowed, rec.Code)
		}
	}
}
