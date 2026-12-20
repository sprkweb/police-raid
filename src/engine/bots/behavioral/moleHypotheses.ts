import type { PlayerId } from '../../../types/game'
import { combinations } from './math'
import { SampleSpace } from './sample'

// MoleHypothesisSpace is a hypotheses space
// where each hypothesis is a possible team of moles
export class MoleHypothesisSpace {
    // Hypotheses about who are the moles
    // Each hypothesis is an array of moles PlayerId[]
    readonly moleHypotheses: SampleSpace<readonly PlayerId[]>

    // Initialize with all possible hypotheses
    constructor(moleHypotheses: SampleSpace<readonly PlayerId[]>) {
        this.moleHypotheses = moleHypotheses
    }

    // Initialize with all possible hypotheses for given players and moleCount
    static forPlayers(
        playerIds: readonly PlayerId[],
        moleCount: number,
    ): MoleHypothesisSpace {
        const moleCombinations = combinations(playerIds, moleCount)
        if (moleCombinations.length === 0) {
            return new this(new SampleSpace([]))
        }

        const probability = 1 / moleCombinations.length
        const hypotheses = moleCombinations.map((moles) => ({
            value: moles,
            probability,
        }))
        return new this(new SampleSpace(hypotheses))
    }

    /** P(F) is probability of condition F being true */
    probability(F: (H: readonly PlayerId[]) => boolean): number {
        return this.moleHypotheses.probability(F)
    }

    count(): number {
        return this.moleHypotheses.count()
    }

    /**
     * Return hypothesis space where the probability of hypotheses H are updated
     * after an event E using likelihood function P(E | H)
     */
    bayesianInference(
        likelihood: (h: readonly PlayerId[]) => number,
    ): MoleHypothesisSpace {
        return new MoleHypothesisSpace(
            this.moleHypotheses
                .map((h) => ({
                    ...h,
                    probability: h.probability * likelihood(h.value),
                }))
                .normalize(),
        )
    }
}

type EvidenceSource = 'raid' | 'vote' | 'proposal'

/**
 * Sums of log P(event | mole assignment, preceding history), grouped by event
 * kind.
 */
interface LogLikelihood {
    moles: readonly PlayerId[]
    raid: number
    vote: number
    proposal: number
}

export class MoleHypothesisEvidence {
    // Each hypothesis is a possible team of moles, with log likelihoods for each event type
    private readonly moleEvidence: readonly Readonly<LogLikelihood>[]

    private constructor(moleEvidence: readonly Readonly<LogLikelihood>[]) {
        this.moleEvidence = moleEvidence
    }

    static forPlayers(
        playerIds: readonly PlayerId[],
        moleCount: number,
    ): MoleHypothesisEvidence {
        // The uniform prior cancels when normalizing log likelihoods.
        return new MoleHypothesisEvidence(
            combinations(playerIds, moleCount).map((moles) => ({
                moles,
                raid: 0,
                vote: 0,
                proposal: 0,
            })),
        )
    }

    // Discard impossible assignments and accumulate the new observation.
    observe(
        source: EvidenceSource,
        likelihood: (moles: readonly PlayerId[]) => number,
        possible?: (moles: readonly PlayerId[]) => boolean,
    ): MoleHypothesisEvidence {
        const evidence = possible
            ? this.moleEvidence.filter((e) => possible(e.moles))
            : this.moleEvidence

        return new MoleHypothesisEvidence(
            evidence.map((e) => ({
                ...e,
                [source]: e[source] + Math.log(likelihood(e.moles)),
            })),
        )
    }

    filter(F: (moles: readonly PlayerId[]) => boolean): MoleHypothesisEvidence {
        return new MoleHypothesisEvidence(
            this.moleEvidence.filter((evidence) => F(evidence.moles)),
        )
    }

    normalize(
        weight: (hypothesis: Readonly<LogLikelihood>) => number,
    ): SampleSpace<readonly PlayerId[]> {
        const weights = this.moleEvidence.map(weight)
        if (!weights.length) return new SampleSpace([])
        const max = Math.max(...weights)
        if (!Number.isFinite(max)) {
            throw new Error(
                'Cannot normalize log weights without finite positive mass.',
            )
        }
        const masses = weights.map((weight) => Math.exp(weight - max))
        const sum = masses.reduce((a, b) => a + b, 0)
        const normalized = masses.map((mass) => mass / sum)

        return new SampleSpace(
            this.moleEvidence.map((evidence, i) => ({
                value: evidence.moles,
                probability: normalized[i],
            })),
        )
    }
}
