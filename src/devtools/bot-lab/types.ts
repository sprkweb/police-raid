import type { BotConfig } from '../../engine/bots/types'
import type { GameEvent, GameState, PlayerId, Role } from '../../types/game'

export const SCHEMA_VERSION = 1
export interface MatchConfig {
    seed: number
    bots: BotConfig[]
}
export interface Hypothesis {
    moles: PlayerId[]
    probability: number
}
export interface DecisionRecord {
    type: 'decision'
    decision: number
    historyIndex: number
    seat: number
    actorId: PlayerId
    algorithm: string
    kind: 'proposal' | 'vote' | 'raid'
    action: string | string[]
    context: {
        role: Role | null | undefined
        knownMoles?: PlayerId[]
        playerIds: PlayerId[]
        currentRound: number
        consecutiveRejections: number
        requiredSabotages: number
        scores: { police: number; moles: number }
        history: GameEvent[]
        proposedTeam?: PlayerId[]
        teamSize?: number
        proposerId?: PlayerId
    }
    alternatives?: {
        action: string | string[]
        utility: number
        probability: number
    }[]
    beliefs?: {
        modelId: string
        common: Hypothesis[]
        actorConditioned: Hypothesis[]
        fallbackToLevel0: boolean
    }
    explanation?: string
}
export interface InferenceRecord {
    type: 'inference'
    modelId: string
    eventIndex: number
    historyIndex: number
    source: 'decision' | 'post-match-analysis'
    before: Hypothesis[]
    after: Hypothesis[]
    likelihoods: {
        moles: string[]
        likelihood: number
        votes?: { actorId: PlayerId; vote: string; probability: number }[]
    }[]
}
export type TraceRecord =
    | { type: 'public-event'; eventIndex: number; event: GameEvent }
    | DecisionRecord
    | InferenceRecord

export interface MatchManifest {
    schemaVersion: number
    kind: 'match'
    config: MatchConfig
    code: { revision: string | null; dirty: boolean | null; note: string }
    runtime: string
    diagnostics: boolean
    setup: {
        players: { id: PlayerId; role: Role | null }[]
        initialProposerId: PlayerId
    }
}
export interface MatchSummary {
    winner: 'Police' | 'Moles'
    scores: { police: number; moles: number }
    terminalReason: 'score' | 'rejection-limit'
    eventCount: number
    decisionCount: number
    rngDraws: number
}
export interface MatchArtifacts {
    manifest: MatchManifest
    trace: TraceRecord[]
    summary: MatchSummary
}
export interface MatchResult extends MatchArtifacts {
    state: GameState
}
