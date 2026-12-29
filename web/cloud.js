// The build exposes exactly these two public values. Serving web/ directly is a demo.
const url = import.meta.env?.AMPLIFY_BACKEND_URL;
const key = import.meta.env?.AMPLIFY_BACKEND_PUBLISHABLE_KEY;
export const configured = Boolean(url && key);

let clientPromise;
function backend() {
  if (!configured) throw new Error('This build has no Amplify backend.');
  clientPromise ??= import('@aws-amplifygen3/backend-client-js').then(({ createClient }) =>
    createClient(url, key),
  );
  return clientPromise;
}

function unwrap({ data, error }) {
  if (error) {
    const failure = new Error(
      error.status === 0
        ? 'Cannot reach the server. Check your connection and try again.'
        : error.message || error.code || 'Amplify request failed.',
    );
    failure.code = error.code;
    throw failure;
  }
  return data;
}

export async function rpc(name, args = {}) {
  const api = await backend();
  return unwrap(await api.rpc(name, args));
}

export async function getUser() {
  if (!configured) return null;
  const { auth } = await backend();
  return unwrap(await auth.getSession())?.session?.user ?? null;
}

async function authenticate(method, email, password) {
  const { auth } = await backend();
  const result = unwrap(await auth[method].email({ email: email.trim(), password }));
  const user = result?.session?.user ?? (await getUser());
  if (!user) throw new Error('No active session. Check your email and sign in again.');
  return user;
}

export function signIn(email, password) {
  return authenticate('signIn', email, password);
}

export function signUp(email, password) {
  return authenticate('signUp', email, password);
}

export async function signOut() {
  const { auth } = await backend();
  unwrap(await auth.signOut());
}
