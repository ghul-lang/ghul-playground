// The only sites a program running here can send HTTP requests to: the two
// that Rosetta Code solutions read, over HTTPS alone.
//
// A request leaves from the visitor's browser, and a link to a program in one
// of the playground's collections runs it without a press of Run. So a program
// doesn't choose where a visitor's browser sends requests; this list does. Add
// a site only if a published program needs it, the site lets other sites'
// pages read it, and it answers without a redirect, since redirects aren't
// followed.
export const HTTP_ORIGINS = ['https://rosettacode.org', 'https://httpbin.org'];
