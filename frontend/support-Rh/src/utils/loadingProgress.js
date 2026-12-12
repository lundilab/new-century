/* Progression simulée d'une opération longue (voir components/LoadingProgress). */
export function simulatedProgress(elapsedSeconds, estimatedSeconds) {
  if (elapsedSeconds <= 0) return 0
  const ratio = elapsedSeconds / Math.max(estimatedSeconds, 1)
  // 1 - e^(-2.3·t/T) : ~90 % à la durée estimée, jamais 100 % avant la fin.
  return Math.min(95, Math.round((1 - Math.exp(-2.3 * ratio)) * 100))
}
