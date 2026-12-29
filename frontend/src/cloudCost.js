// Prix public de Backblaze B2 (décembre 2026) : 6,95 $ par To et par mois, 10 Go gratuits, lecture gratuite
// jusqu'à 3 fois le volume stocké puis 0,01 $ par Go. Estimation hors taxes ; rien pour les autres fournisseurs.
const GB = 1e9
const PER_GB = 0.00695
export const FREE_GB = 10
const READ_PER_GB = 0.01

/** { over, storage, reading, freeReading } : octets au-delà du stockage gratuit, dollars par mois, octets lus gratuitement, ou null si le prix n'est pas connu. */
export function monthlyCost(account, readBytes = 0) {
  if (!/(^|\.)backblazeb2\.com$/i.test((account.s3?.endpoint || '').replace(/^https?:\/\//i, '').replace(/[:/].*$/, ''))) return null
  const freeReading = account.used * 3
  const over = Math.max(0, account.used - FREE_GB * GB)
  return {
    over,
    storage: (over / GB) * PER_GB,
    reading: Math.max(0, (readBytes - freeReading) / GB) * READ_PER_GB,
    freeReading,
  }
}

export const formatDollars = (n) => (n <= 0 ? '0 $' : n < 0.01 ? 'moins de 0,01 $' : `${n.toFixed(2).replace('.', ',')} $`)
