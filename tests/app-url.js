// The real app under test: Worker, local D1 and assets served by wrangler.
// WebKit refuses to open port 4190, which the Fetch standard blocks.
export const appURL = 'http://127.0.0.1:4191';
