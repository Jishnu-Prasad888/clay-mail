package main

import (
	"net/http"
	"strings"
)

// guardRuntime rejects calls into the Go side that did not come from the app's
// own runtime. On desktop, Wails accepts any request to /wails/runtime, even a
// GET with the call in its query string, so an email frame that navigated
// itself there could call the app's methods (send mail, approve agent drafts).
// The runtime always sends its calls with fetch and a custom header, which a
// navigation, image, form or link can't carry; the mail frame's content
// security policy keeps its scripts from using fetch on the app's scheme.
func guardRuntime(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.Path
		var header string
		switch {
		case path == "/wails/runtime":
			header = "x-wails-client-id"
		case strings.HasPrefix(path, "/wails/stream/"):
			header = "x-wails-stream-session"
		}
		if header != "" && r.Header.Get(header) == "" {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}
