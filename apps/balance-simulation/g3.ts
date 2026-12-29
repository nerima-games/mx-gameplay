import { fileURLToPath } from 'node:url'
import { runCampaignCli } from '../../scripts/balance/campaign-cli.js'
import { runBalanceSeed } from './seed-run.js'

const script = fileURLToPath(import.meta.url)
const root = fileURLToPath(new URL('../..', import.meta.url))

const diagnosticsDirectory = process.env['G3_DIAGNOSTICS_DIR']
void runCampaignCli(script, root, process.argv.slice(2), (seed, policy, onWatch) => runBalanceSeed(seed, policy, onWatch, diagnosticsDirectory)).then((status) => {
  process.exitCode = status
})
