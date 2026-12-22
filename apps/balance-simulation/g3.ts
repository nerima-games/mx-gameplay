import { fileURLToPath } from 'node:url'
import { runCampaignCli } from '../../scripts/balance/campaign-cli.js'

const script = fileURLToPath(import.meta.url)
const root = fileURLToPath(new URL('../..', import.meta.url))

void runCampaignCli(script, root, process.argv.slice(2)).then((status) => {
  process.exitCode = status
})
