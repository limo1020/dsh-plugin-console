export interface StartupReviewRow {
  name: string
  version: string | null
  enabled: boolean
}

export interface StartupReviewDifference {
  name: string
  before: StartupReviewRow | null
  after: StartupReviewRow | null
  kind: 'added' | 'removed' | 'changed'
  versionChanged: boolean
  enabledChanged: boolean
}

export interface StartupReview {
  fingerprint: string
  currentCount: number
  baseline: { observedAt: number; kind: 'manual' | 'verified'; pluginCount: number } | null
  configurationChanged: boolean | null
  differences: StartupReviewDifference[]
}
