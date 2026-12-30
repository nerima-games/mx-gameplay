type ProbeRecord = Readonly<Record<string, unknown>>

const LIMIT = 5000
let records: ProbeRecord[] = []
let next = 0

export const resetProbe = (): void => { records = []; next = 0 }

export const recordProbe = (record: ProbeRecord): void => {
  if (records.length < LIMIT) records.push(record)
  else {
    records[next] = record
    next = (next + 1) % LIMIT
  }
}

export const flushProbe = (write: (record: ProbeRecord) => void): void => {
  const ordered = records.length < LIMIT ? records : [...records.slice(next), ...records.slice(0, next)]
  for (const record of ordered) write(record)
  resetProbe()
}
