/* Mot de passe provisoire robuste, genere dans le navigateur (crypto). */
const LOWER = 'abcdefghijkmnpqrstuvwxyz'
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
const DIGITS = '23456789'
const ALL = LOWER + UPPER + DIGITS

function pick(alphabet, random) {
  return alphabet[random % alphabet.length]
}

/* 4 groupes de 4 caracteres sans ambiguite (ni 0/O ni 1/l/I), ex. « Kq7m-Xr4t-9pWe-Hn3z ».
   Chaque groupe contient au moins une majuscule, une minuscule et un chiffre. */
export function generateTemporaryPassword(randomSource = (count) => crypto.getRandomValues(new Uint32Array(count))) {
  const random = randomSource(16)
  const groups = []
  for (let group = 0; group < 4; group += 1) {
    const offset = group * 4
    const chars = [pick(UPPER, random[offset]), pick(LOWER, random[offset + 1]), pick(DIGITS, random[offset + 2]), pick(ALL, random[offset + 3])]
    // Position variable des classes de caracteres dans le groupe.
    const shift = random[offset] % 4
    groups.push([...chars.slice(shift), ...chars.slice(0, shift)].join(''))
  }
  return groups.join('-')
}

/* Controles affiches avant l'envoi du nouveau mot de passe (le serveur reste l'arbitre). */
export function passwordProblems(value, { current = '' } = {}, fr = true) {
  const problems = []
  if (value.length < 3) problems.push(fr ? 'au moins 3 caractères' : 'at least 3 characters')
  if (current && value === current) problems.push(fr ? 'différent de l’actuel' : 'different from the current one')
  return problems
}
