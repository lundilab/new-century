/* « Mot de passe oublie » : lien de suivi memorise et codes a 4 chiffres. */
export const RESET_TOKEN_KEY = 'ncil-reset-token'

export function readResetToken() {
  try { return window.localStorage.getItem(RESET_TOKEN_KEY) || '' } catch { return '' }
}

export function storeResetToken(token) {
  try {
    if (token) window.localStorage.setItem(RESET_TOKEN_KEY, token)
    else window.localStorage.removeItem(RESET_TOKEN_KEY)
  } catch { /* stockage indisponible : le suivi reste possible pendant la session */ }
}

const SEQUENCES = ['0123456789012', '9876543210987']

/* 0000, 1111… ou suite (1234, 4321, 7890) : refuse (meme regle que le serveur). */
export function isWeakCode(code) {
  return new Set(code).size === 1 || SEQUENCES.some((sequence) => sequence.includes(code))
}

/* Code aleatoire a 4 chiffres, jamais trivial. */
export function randomCode() {
  const values = new Uint32Array(1)
  for (;;) {
    window.crypto.getRandomValues(values)
    const code = String(values[0] % 10000).padStart(4, '0')
    if (!isWeakCode(code)) return code
  }
}
