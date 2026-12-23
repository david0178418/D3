// The bootstrap is inlined at build time. This document needs no network,
// including connections CSP alone cannot govern (e.g. WebRTC and preconnect).
export const isolationHeaders = {
	"Cache-Control": "no-store",
	"Referrer-Policy": "no-referrer",
	"X-Content-Type-Options": "nosniff",
	"X-DNS-Prefetch-Control": "off",
	"Connection-Allowlist": "()",
	"Permissions-Policy":
		"camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=(), " +
		"clipboard-write=(), fullscreen=(), payment=(), usb=(), serial=()",
	"Content-Security-Policy":
		"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; " +
		"font-src data:; media-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts",
}
