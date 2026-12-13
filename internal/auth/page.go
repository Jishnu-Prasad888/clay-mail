package auth

import (
	"html/template"
	"net/http"
)

var pageTemplate = template.Must(template.New("page").Parse(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{{if .OK}}Signed in{{else}}Sign-in not completed{{end}} · Clay Mail</title>
<style>
:root{color-scheme:light dark;--bg:#e9e9ed;--card:#fff;--text:#17171a;--muted:#686872;--ok:#1d7a44;--okbg:#dcf3e4;--bad:#c0353c;--badbg:#f9dfe0}
@media (prefers-color-scheme:dark){:root{--bg:#0c0c0e;--card:#171719;--text:#f4f4f5;--muted:#94949d;--ok:#62c98a;--okbg:#1d3527;--bad:#f2868a;--badbg:#3d2224}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--text);
font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,Ubuntu,sans-serif}
.card{width:min(440px,calc(100vw - 32px));background:var(--card);border-radius:18px;padding:40px 32px;text-align:center;
animation:in .35s cubic-bezier(.2,0,0,1)}
.icon{width:64px;height:64px;border-radius:50%;display:grid;place-items:center;margin:0 auto 20px;background:{{if .OK}}var(--okbg){{else}}var(--badbg){{end}};color:{{if .OK}}var(--ok){{else}}var(--bad){{end}}}
.icon svg{width:32px;height:32px}{{if .OK}}.icon path{stroke-dasharray:30;stroke-dashoffset:30;animation:draw .45s .15s cubic-bezier(.2,0,0,1) forwards}{{end}}
h1{font-size:22px;font-weight:600;letter-spacing:-.025em;margin:0 0 8px}p{margin:0;color:var(--muted)}
@keyframes in{from{opacity:0;transform:translateY(8px) scale(.98)}}@keyframes draw{to{stroke-dashoffset:0}}
@media (prefers-reduced-motion:reduce){*{animation:none!important}.icon path{stroke-dashoffset:0}}
</style></head><body><main class="card">
<div class="icon">{{if .OK}}<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>{{else}}<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M12 7v6M12 17h.01"/></svg>{{end}}</div>
<h1>{{if .OK}}You're signed in{{else}}Sign-in not completed{{end}}</h1>
<p>{{if .OK}}Clay Mail is fetching your mail. You can close this tab.{{else}}{{.Message}}{{end}}</p>
</main>{{if .OK}}<script>setTimeout(function(){window.close()},1500)</script>{{end}}</body></html>`))

func writePage(w http.ResponseWriter, ok bool, message string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'")
	_ = pageTemplate.Execute(w, struct {
		OK      bool
		Message string
	}{ok, message})
}
