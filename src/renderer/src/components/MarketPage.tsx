import { useConsole } from '../lib/store'
import { InstallQueue } from './InstallQueue'
import { MarketTab } from './MarketTab'

export default function MarketPage() {
  const { state } = useConsole()
  return (
    <section className="install install--market" aria-label="插件市场">
      <MarketTab profile={state.activeProfile} />
      <InstallQueue />
    </section>
  )
}
