import { FREE_GB, formatDollars, monthlyCost } from '../cloudCost'

/** Go comptés comme sur la facture de B2 : 1000 Mo. */
export const go = (bytes) => `${(bytes / 1e9).toFixed(1).replace('.', ',')} Go`

/** Où en sont les 10 Go gratuits de B2 : ce qui reste, ou de combien ils sont dépassés. Rien pour les autres fournisseurs. */
export default function FreeTier({ account }) {
  const cost = monthlyCost(account)
  if (!cost) return null
  if (cost.over <= 0) return <small className="free-tier">✔ Encore gratuit : {go(account.used)} sur {FREE_GB} Go</small>
  return (
    <small className="free-tier over" title="Estimation au prix public de B2, hors taxes. La facture de Backblaze fait foi.">
      ⚠ Les {FREE_GB} Go gratuits sont dépassés de {go(cost.over)} : environ {formatDollars(cost.storage)} par mois
    </small>
  )
}
