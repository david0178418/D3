// Pages accepts a custom CNAME on an externally managed DNS zone. Pass the
// original request to the private Worker, including its hostname and Origin.
// All assets, sandbox headers and routing still come from that one deployment.
export default {
	fetch(request, env) {
		return env.COMPANION.fetch(request)
	},
}
