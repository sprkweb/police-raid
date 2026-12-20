import type { PlayerId } from '../../../types/game'
import { combinations } from './math'
import { SampleSpace } from './sample'

// MoleHypothesisSpace is a hypotheses space
// where each hypothesis is a possible team of moles
export class MoleHypothesisSpace {
    // Hypotheses about who are the moles
    // Each hypothesis is an array of moles PlayerId[]
    moleHypotheses: SampleSpace<PlayerId[]>

    // Initialize with all possible hypotheses
    constructor(moleHypotheses: SampleSpace<PlayerId[]>) {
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

interface HypothesisEvidence {
    moles: PlayerId[]
    raid: number
    vote: number
    proposal: number
}

// Keep even tiny alternatives aligned across the two distributions.
function normalizeLogWeights(weights: number[]): number[] {
    if (!weights.length) return []
    const max = Math.max(...weights)
    if (!Number.isFinite(max)) {
        throw new Error(
            'Cannot normalize log weights without finite positive mass.',
        )
    }
    const masses = weights.map((weight) => Math.exp(weight - max))
    const sum = masses.reduce((a, b) => a + b, 0)
    return masses.map((mass) => mass / sum)
}

export class MoleHypothesisEvidence {
    private rows: HypothesisEvidence[]

    private constructor(rows: HypothesisEvidence[]) {
        this.rows = rows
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

    observe(
        source: EvidenceSource,
        likelihood: (moles: readonly PlayerId[]) => number,
        possible?: (moles: readonly PlayerId[]) => boolean,
    ): void {
        if (possible) this.rows = this.rows.filter((row) => possible(row.moles))
        for (const row of this.rows) {
            row[source] += Math.log(likelihood(row.moles))
        }
    }

    distribution(actorId?: PlayerId): MoleHypothesisSpace {
        // Condition each component before mixing. Never feed the pool back into evidence.
        const rows =
            actorId === undefined
                ? this.rows
                : this.rows.filter((row) => !row.moles.includes(actorId))
        const raidOnly = normalizeLogWeights(rows.map((row) => row.raid))
        const all = normalizeLogWeights(
            rows.map((row) => row.raid + row.vote + row.proposal),
        )
        return new MoleHypothesisSpace(
            new SampleSpace(
                rows.map(({ moles }, i) => ({
                    value: moles,
                    probability: 0.7 * raidOnly[i] + 0.3 * all[i],
                })),
            ),
        )
    }
}
