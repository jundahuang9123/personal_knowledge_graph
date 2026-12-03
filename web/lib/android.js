// The Android activity injects the bridge only into the packaged application.
const origin = 'https://appassets.androidplatform.net';
export const android = globalThis.location?.origin === origin && location.pathname === '/app/index.html'
  ? globalThis.PersonalGraphAndroid : null;
export const androidRedirect = 'io.github.jundahuang9123.personalgraph:/oauth2redirect';

// The SDK redeems the code with its stored native redirect URI. Its browser
// history cleanup needs a same-origin URL containing the returned parameters.
export function callbackUrl(query) {
  const params = new URLSearchParams(query);
  if (!params.get('state') || !(params.has('code') || params.has('error'))) throw Error('Incomplete sign-in response.');
  const current = new URL('/app/index.html',origin);
  current.search = params.toString();
  return current.href;
}
