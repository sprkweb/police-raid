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
import { MoleHypothesisSpace } from './moleHypotheses'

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
        return (
            this.hypotheses
                .get(ctx)

                // likelihood of me being mole == 0
                // even if I were a mole, I'd act from a position that I am not
                .bayesianInference((h) => (h.includes(ctx.actorId) ? 0 : 1))
        )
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

        return teams.map((team) => ({
            action: team,
            utility: hypotheses.probability(
                // probability that there are not enough moles to sabotage
                (h) =>
                    h.filter((m) => team.includes(m)).length <
                    ctx.requiredSabotages,
            ),
        }))
    }

    estimateTeamVote(ctx: BotVoteContext): readonly Utility<Vote>[] {
        const hypotheses = this.getHypotheses(ctx)
        if (hypotheses.count() === 0) {
            // rare case, no possible hypotheses
            // fallback to level 0 strategy
            return this.level0Estimator.estimateTeamVote(ctx)
        }

        let utility = hypotheses.probability(
            // probability that there are not enough moles to sabotage
            (h) =>
                h.filter((m) => ctx.proposedTeam.includes(m)).length <
                ctx.requiredSabotages,
        )

        // hammer
        if (ctx.consecutiveRejections >= ctx.playerIds.length - 1) {
            utility += ctx.role === Role.Mole ? 1.4 : 2.5
        }

        return [
            { action: 'Approve', utility: utility },
            { action: 'Reject', utility: 1 - utility },
        ]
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

/** Optional synchronous observation, with no extra likelihood evaluations. */
export interface HypothesisUpdate {
    eventIndex: number
    before: { moles: PlayerId[]; probability: number }[]
    after: { moles: PlayerId[]; probability: number }[]
    likelihoods: {
        moles: PlayerId[]
        likelihood: number
        votes?: { actorId: PlayerId; vote: Vote; probability: number }[]
    }[]
}

/**
 * MoleHypothesesFromHistory returns hypotheses about moles based on event
 * history and other players' expected strategy. It caches the previous
 * hypotheses and automatically updates them when it sees new events in the
 * context. It assumes all the previous events stay the same. The hypotheses are
 * not specific to anyone's POV and can be reused between different bots (as
 * long as expected level k-1 strategy stays the same)
 */
export class MoleHypothesesFromHistory {
    onUpdate?: (update: HypothesisUpdate) => void
    private previousLevelStrategy: BehavioralStrategy
    private hypotheses: MoleHypothesisSpace | undefined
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

    get(ctx: BotMatchContext): MoleHypothesisSpace {
        if (this.hypotheses === undefined) {
            this.hypotheses = MoleHypothesisSpace.forPlayers(
                ctx.playerIds,
                ctx.moleIds.length,
            )
        }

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
            const before = this.onUpdate ? this.snapshot() : undefined
            const likelihoods: HypothesisUpdate['likelihoods'] = []
            const observeLikelihood = (
                moles: readonly PlayerId[],
                likelihood: number,
                votes?: NonNullable<
                    HypothesisUpdate['likelihoods'][number]['votes']
                >,
            ) => {
                if (this.onUpdate)
                    likelihoods.push({
                        moles: [...moles],
                        likelihood,
                        ...(votes ? { votes } : {}),
                    })
                return likelihood
            }
            switch (event.kind) {
                case 'raid':
                    this.hypotheses = this.hypotheses.bayesianInference(
                        (moles) =>
                            observeLikelihood(
                                moles,
                                this.raidLikelihood(eventCtx, event, moles),
                            ),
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
                    this.hypotheses = this.hypotheses.bayesianInference(
                        (moles) =>
                            observeLikelihood(
                                moles,
                                this.proposalLikelihood(eventCtx, event, moles),
                            ),
                    )
                    break

                case 'votes':
                    this.hypotheses = this.hypotheses.bayesianInference(
                        (moles) => {
                            const votes = this.onUpdate
                                ? ([] as NonNullable<
                                      HypothesisUpdate['likelihoods'][number]['votes']
                                  >)
                                : undefined
                            return observeLikelihood(
                                moles,
                                this.votesLikelihood(
                                    eventCtx,
                                    event,
                                    moles,
                                    votes,
                                ),
                                votes,
                            )
                        },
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
            if (this.onUpdate && before)
                this.onUpdate({
                    eventIndex: this.index + 1,
                    before,
                    after: this.snapshot(),
                    likelihoods,
                })
        }

        return this.hypotheses
    }

    private snapshot(): HypothesisUpdate['before'] {
        return this.hypotheses!.moleHypotheses.samplePoints.map(
            ({ value, probability }) => ({ moles: [...value], probability }),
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
            const p = hisStrategy.probability((a) => a == 'Sabotage')

            for (let j = molesInTeam.length; j >= 1; j--)
                dp[j] = dp[j - 1] * p + dp[j] * (1 - p)
            dp[0] *= 1 - p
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
        contributions?: NonNullable<
            HypothesisUpdate['likelihoods'][number]['votes']
        >,
    ): number {
        const { team, votes } = event

        // to get the probability of the given vote results,
        // we multiply each player's probabilities to vote this exact outcome
        return ctx.playerIds
            .map((player) => {
                const probability = this.previousLevelStrategy
                    .strategyForTeamVote({
                        ...ctx,
                        moleIds: moles,
                        proposedTeam: team,
                        actorId: player,
                        role: moles.includes(player) ? Role.Mole : Role.Police,
                    })
                    .probability((a) => votes[player] == a)
                contributions?.push({
                    actorId: player,
                    vote: votes[player],
                    probability,
                })
                return probability
            })
            .reduce((acc, p) => acc * p, 1)
    }
}
