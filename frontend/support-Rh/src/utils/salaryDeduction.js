// Retenue sur salaire d'une école (NCIL : 5,5 %), à la place des arriérés :
// total à payer = salaire du mois - retenue. Le taux vient du serveur.

// Retenue = salaire × taux / 100, arrondie au centime (comme le serveur).
export function deductionFor(salary, rate) {
  if (!Number(rate) || salary === null || salary === undefined || salary === '') return 0
  return Math.round(Number(salary) * Number(rate)) / 100
}

// « 5,5 % » (fr) ou « 5.5% » (en).
export function formatRate(rate, fr = true) {
  return fr ? `${String(rate).replace('.', ',')} %` : `${rate}%`
}
