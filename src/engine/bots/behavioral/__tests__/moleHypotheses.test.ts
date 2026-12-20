import { describe, expect, it } from 'vitest'

import { MoleHypothesisEvidence, MoleHypothesisSpace } from '../moleHypotheses'
import { SampleSpace } from '../sample'

describe('MoleHypothesisSpace', () => {
    it('assigns equal priors to all possible mole teams', () => {
        const space = MoleHypothesisSpace.forPlayers(['A', 'B', 'C', 'D'], 2)
        expect(space.count()).toBe(6)
        expect(space.probability((h) => h.includes('A'))).toBeCloseTo(0.5)
        expect(
            space.probability((h) => h.includes('A') && h.includes('B')),
        ).toBeCloseTo(1 / 6)
        expect(MoleHypothesisSpace.forPlayers(['A'], 2).count()).toBe(0)
        expect(
            MoleHypothesisSpace.forPlayers(['A'], 0).probability(
                (h) => h.length === 0,
            ),
        ).toBe(1)
    })
    it('applies Bayes rule with unequal priors, removes impossible hypotheses and leaves priors intact', () => {
        const prior = new MoleHypothesisSpace(
            new SampleSpace([
                { value: ['A'], probability: 0.2 },
                { value: ['B'], probability: 0.3 },
                { value: ['C'], probability: 0.5 },
            ]),
        )
        const posterior = prior.bayesianInference((h) =>
            h.includes('A') ? 0.5 : h.includes('B') ? 1 : 0,
        )
        expect(posterior.count()).toBe(2)
        expect(posterior.probability((h) => h.includes('A'))).toBeCloseTo(0.25)
        expect(posterior.probability((h) => h.includes('B'))).toBeCloseTo(0.75)
        expect(prior.probability((h) => h.includes('A'))).toBe(0.2)
        expect(posterior.bayesianInference(() => 0).count()).toBe(0)
    })
})

describe('MoleHypothesisEvidence', () => {
    it('accumulates each source separately and pools normalized likelihood products', () => {
        const evidence = MoleHypothesisEvidence.forPlayers(['A', 'B', 'C'], 1)
        const isA = (moles: readonly string[]) => moles.includes('A')
        evidence.observe('raid', (h) => (isA(h) ? 0.8 : 0.2))
        evidence.observe('vote', (h) => (isA(h) ? 0.1 : 0.5))
        evidence.observe('proposal', (h) => (isA(h) ? 0.3 : 0.6))
        evidence.observe('vote', (h) => (isA(h) ? 0.2 : 0.4))
        expect(evidence['rows'][0]).toEqual({
            moles: ['A'],
            raid: Math.log(0.8),
            vote: Math.log(0.1) + Math.log(0.2),
            proposal: Math.log(0.3),
        })
        const a = 0.8 * 0.1 * 0.3 * 0.2
        const b = 0.2 * 0.5 * 0.6 * 0.4
        expect(evidence.distribution('C').probability(isA)).toBeCloseTo(
            0.7 * 0.8 + (0.3 * a) / (a + b),
            12,
        )
        expect(evidence.distribution().probability(isA)).toBeCloseTo(
            (0.7 * 0.8) / 1.2 + (0.3 * a) / (a + 2 * b),
            12,
        )
    })

    it('recovers tiny likelihoods even after normalization underflows', () => {
        const evidence = MoleHypothesisEvidence.forPlayers(['A', 'B'], 1)
        const isA = (h: readonly string[]) => h.includes('A')
        for (let i = 0; i < 100; i++)
            evidence.observe('raid', (h) => (isA(h) ? 1e-10 : 1e-20))
        expect(evidence.distribution().probability(isA)).toBe(1)
        expect(evidence.distribution('A').count()).toBe(1)
        for (let i = 0; i < 100; i++)
            evidence.observe('raid', (h) => (isA(h) ? 1e-20 : 1e-10))
        expect(evidence.distribution().probability(isA)).toBeCloseTo(0.5, 9)
    })

    it('rejects nonempty evidence with no positive mass', () => {
        const evidence = MoleHypothesisEvidence.forPlayers(['A', 'B'], 1)
        evidence.observe('proposal', () => 0)
        expect(() => evidence.distribution()).toThrow(
            'Cannot normalize log weights',
        )
    })
})
