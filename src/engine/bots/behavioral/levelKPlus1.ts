import {
    Role,
    type GameEvent,
    type PlayerId,
    type RaidAction,
    type Vote,
} from '../../../types/game'
import type { PlayerCount } from '../../constants'
import { notRandom, type RandomFn } from '../../rng'
import {
    countApproves,
    isRaidSuccessful,
    isTeamApproved,
    requiredSabotagesForRound,
} from '../../rules'
import type {
    BotMatchContext,
    BotProposeContext,
    BotRaidContext,
    BotVoteContext,
} from '../types'
import type { BehavioralStrategy } from './behavioralStrategy'
import { Level0Estimator } from './level0'
import {
    type ActionUtilityEstimator,
    type Utility,
} from './logitQuantalResponse'
import { combinations } from './math'
import { MoleHypothesisEvidence, MoleHypothesisSpace } from './moleHypotheses'
import { proposalUtility, voteUtilities } from './utilityHeuristics'

export class LevelKPlus1Estimator implements ActionUtilityEstimator {
    readonly hypotheses: MoleHypothesesFromHistory
    // level0Estimator can be used for actions when hypotheses are not needed / nonexistent
    private level0Estimator: Level0Estimator

    constructor(hypotheses: MoleHypothesesFromHistory) {
        this.hypotheses = hypotheses
        this.level0Estimator = new Level0Estimator()
    }

    /**
     * Gets a hypotheses space from this player's POV. Note: because these
     * hypotheses assume that the player is innocent, in rare cases there might
     * be no hypotheses left, so fallback is always needed. This might happen,
     * for example, when, based on raid history, it is possible to tell with
     * 100% certainty that this player is a mole (there are no possible
     * hypotheses left where he is innocent). Fallback is human-like "play dumb
     * and pretend that it is not obvious that I am a mole": basically, use
     * level 0 strategy
     */
    private getHypotheses(ctx: BotMatchContext): MoleHypothesisSpace {
        return this.hypotheses.get(ctx, ctx.actorId)
    }

    estimateProposedTeam(
        ctx: BotProposeContext,
    ): readonly Utility<PlayerId[]>[] {
        const hypotheses = this.getHypotheses(ctx)
        if (hypotheses.count() === 0) {
            // rare case, no possible hypotheses
            // fallback to level 0 strategy
            return this.level0Estimator.estimateProposedTeam(ctx)
        }

        const teams = combinations(ctx.playerIds, ctx.teamSize)

        return teams.map((team) => {
            const safety = hypotheses.probability(
                (h) =>
                    h.filter((m) => team.includes(m)).length <
                    ctx.requiredSabotages,
            )
            return { action: team, utility: proposalUtility(ctx, team, safety) }
        })
    }

    estimateTeamVote(ctx: BotVoteContext): readonly Utility<Vote>[] {
        const hypotheses = this.getHypotheses(ctx)
        if (hypotheses.count() === 0) {
            // rare case, no possible hypotheses
            // fallback to level 0 strategy
            return this.level0Estimator.estimateTeamVote(ctx)
        }

        const safety = hypotheses.probability(
            // probability that there are not enough moles to sabotage
            (h) =>
                h.filter((m) => ctx.proposedTeam.includes(m)).length <
                ctx.requiredSabotages,
        )

        return voteUtilities(ctx, safety, () => {
            const alternatives = combinations(
                ctx.playerIds.filter((id) => id !== ctx.actorId),
                ctx.proposedTeam.length - 1,
            )
            return Math.max(
                ...alternatives.map((others) =>
                    hypotheses.probability(
                        (h) =>
                            h.filter((m) => others.includes(m)).length <
                            ctx.requiredSabotages,
                    ),
                ),
            )
        })
    }

    estimateRaidAction(ctx: BotRaidContext): readonly Utility<RaidAction>[] {
        // just use algorithm from level 0
        return this.level0Estimator.estimateRaidAction(ctx)
    }
}

/**
 * EventHypothesisContext is the data needed for modeling others' players (level
 * k-1) reasoning during an event to estimate its likelihood under some
 * hypothesis
 */
interface EventHypothesisContext {
    playerIds: readonly PlayerId[]
    moleIds: readonly PlayerId[]
    currentRound: number
    consecutiveRejections: number
    requiredSabotages: number
    scores: { police: number; moles: number }
    history: readonly GameEvent[]
    random: RandomFn
}

/**
 * Bots with the same model of other players share evidence from an append-only
 * match history. Each query conditions that evidence on the requested
 * viewpoint.
 */
export class MoleHypothesesFromHistory {
    private previousLevelStrategy: BehavioralStrategy
    private evidence: MoleHypothesisEvidence | undefined
    private index: number

    private scores: { police: number; moles: number }
    private currentRound: number
    private consecutiveRejections: number

    constructor(previousLevelStrategy: BehavioralStrategy) {
        this.previousLevelStrategy = previousLevelStrategy
        this.index = 0

        this.scores = { police: 0, moles: 0 }
        this.currentRound = 1
        this.consecutiveRejections = 0
    }

    /** Omit actorId for public beliefs, or assume the given actor is innocent. */
    get(ctx: BotMatchContext, actorId?: PlayerId): MoleHypothesisSpace {
        this.updateEvidence(ctx)
        return this.hypothesesFromEvidence(actorId)
    }

    private updateEvidence(ctx: BotMatchContext): void {
        this.evidence ??= MoleHypothesisEvidence.forPlayers(
            ctx.playerIds,
            ctx.moleIds.length,
        )

        for (; this.index < ctx.history.length; this.index++) {
            const eventCtx = {
                playerIds: ctx.playerIds,
                moleIds: ctx.moleIds,
                currentRound: this.currentRound,
                consecutiveRejections: this.consecutiveRejections,
                requiredSabotages: requiredSabotagesForRound(
                    ctx.playerIds.length as PlayerCount,
                    this.currentRound,
                ),
                scores: this.scores,
                history: ctx.history.slice(0, this.index),
                random: notRandom,
            }

            const event = ctx.history[this.index]
            switch (event.kind) {
                case 'raid':
                    this.evidence = this.evidence.observe(
                        'raid',
                        (moles) => this.raidLikelihood(eventCtx, event, moles),
                        (moles) =>
                            moles.filter((m) => event.team.includes(m))
                                .length >= event.sabotageCount,
                    )

                    if (
                        isRaidSuccessful(
                            event.sabotageCount,
                            eventCtx.requiredSabotages,
                        )
                    )
                        this.scores.police++
                    else this.scores.moles++
                    this.currentRound++
                    break

                case 'proposal':
                    this.evidence = this.evidence.observe('proposal', (moles) =>
                        this.proposalLikelihood(eventCtx, event, moles),
                    )
                    break

                case 'votes':
                    this.evidence = this.evidence.observe('vote', (moles) =>
                        this.votesLikelihood(eventCtx, event, moles),
                    )

                    if (
                        isTeamApproved(
                            countApproves(event.votes),
                            ctx.playerIds.length,
                        )
                    )
                        this.consecutiveRejections = 0
                    else this.consecutiveRejections++
                    break
            }
        }
    }

    private hypothesesFromEvidence(actorId?: PlayerId): MoleHypothesisSpace {
        let evidence = this.evidence!

        if (actorId !== undefined)
            // every player acts as if he is innocent
            // so filter out hypotheses where he is a mole
            evidence = evidence.filter((moles) => !moles.includes(actorId))

        // probability based on raids only
        const raidEvidence = evidence.normalize((e) => e.raid)
        // probability based on behavioral reasoning (proposals and votes)
        const withBehavioralEvidence = evidence.normalize(
            (e) => e.raid + e.vote + e.proposal,
        )

        // mix the two distributions
        return new MoleHypothesisSpace(
            raidEvidence.map((h, i) => ({
                ...h,
                probability:
                    0.7 * h.probability +
                    0.3 * withBehavioralEvidence.samplePoints[i].probability,
            })),
        )
    }

    // P(raid | H) is a likelihood of the raid happening given the players are moles
    private raidLikelihood(
        ctx: EventHypothesisContext,
        raid: GameEvent & { kind: 'raid' },
        moles: readonly PlayerId[],
    ): number {
        const { sabotageCount, team } = raid

        const molesInTeam = moles.filter((mole) => team.includes(mole))
        if (sabotageCount > molesInTeam.length) return 0

        // calculate probability of exactly `sabotageCount` sabotages in given circumstances

        // dp[j] stores the probability of getting exactly j sabotages
        let dp = Array.from({ length: molesInTeam.length + 1 }, () => 0)
        dp[0] = 1 // 100% chance of 0 sabotages with 0 moles in team

        for (const mole of molesInTeam) {
            const hisStrategy =
                this.previousLevelStrategy.strategyForRaidAction({
                    ...ctx,
                    moleIds: moles,
                    actorId: mole,
                    role: Role.Mole,
                    proposedTeam: team,
                    proposerId: raid.proposerId,
                })
            const sabotage = hisStrategy.probability((a) => a === 'Sabotage')
            // Subtracting from one loses tiny but possible support probabilities.
            const support = hisStrategy.probability((a) => a === 'Support')

            for (let j = molesInTeam.length; j >= 1; j--)
                dp[j] = dp[j - 1] * sabotage + dp[j] * support
            dp[0] *= support
        }

        return dp[sabotageCount]
    }

    // P(proposal | H) is a likelihood of the proposal happening given the players are moles
    private proposalLikelihood(
        ctx: EventHypothesisContext,
        proposal: GameEvent & { kind: 'proposal' },
        moles: readonly PlayerId[],
    ): number {
        const { proposerId, team } = proposal
        const hisStrategy = this.previousLevelStrategy.strategyForTeamProposal({
            ...ctx,
            moleIds: moles,
            actorId: proposerId,
            role: moles.includes(proposerId) ? Role.Mole : Role.Police,
            teamSize: team.length,
        })

        // probability that he would propose this exact team
        const teamSet = new Set(team)
        return hisStrategy.probability(
            (a) => a.length == team.length && a.every((p) => teamSet.has(p)),
        )
    }

    // P(votes | H) is a likelihood of the votes happening given the players are moles
    private votesLikelihood(
        ctx: EventHypothesisContext,
        event: GameEvent & { kind: 'votes' },
        moles: readonly PlayerId[],
    ): number {
        const { team, votes } = event

        // to get the probability of the given vote results,
        // we multiply each player's probabilities to vote this exact outcome
        return ctx.playerIds
            .map((player) =>
                this.previousLevelStrategy
                    .strategyForTeamVote({
                        ...ctx,
                        moleIds: moles,
                        proposedTeam: team,
                        actorId: player,
                        role: moles.includes(player) ? Role.Mole : Role.Police,
                    })
                    .probability((a) => votes[player] == a),
            )
            .reduce((acc, p) => acc * p, 1)
    }
}
