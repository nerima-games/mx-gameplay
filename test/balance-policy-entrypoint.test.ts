import { expect, it, vi } from 'vitest'
import { runBalanceSeed } from '../apps/balance-simulation/seed-run.js'
import { runCampaignCli } from '../scripts/balance/campaign-cli.js'

vi.mock('../scripts/balance/campaign-cli.js', () => ({ runCampaignCli: vi.fn().mockResolvedValue(0) }))

it('passes the daytime seed runner to the G3 campaign entrypoint', async () => {
  await import('../apps/balance-simulation/g3.js')
  expect(runCampaignCli).toHaveBeenCalledOnce()
  expect(runCampaignCli).toHaveBeenCalledWith(expect.any(String), expect.any(String), expect.any(Array), runBalanceSeed)
})
