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
    const isA = (moles: readonly string[]) => moles.includes('A')

    it('accumulates likelihoods by source and preserves earlier observations', () => {
        const prior = MoleHypothesisEvidence.forPlayers(['A', 'B', 'C'], 1)
        const first = prior
            .observe('raid', (h) => (isA(h) ? 0.8 : 0.2))
            .observe('vote', (h) => (isA(h) ? 0.1 : 0.5))
        const updated = first
            .observe('proposal', (h) => (isA(h) ? 0.3 : 0.6))
            .observe('vote', (h) => (isA(h) ? 0.2 : 0.4))

        expect(prior.normalize((e) => e.raid).probability(isA)).toBeCloseTo(
            1 / 3,
            12,
        )
        expect(first.normalize((e) => e.vote).probability(isA)).toBeCloseTo(
            0.1 / 1.1,
            12,
        )
        expect(updated.normalize((e) => e.raid).probability(isA)).toBeCloseTo(
            0.8 / 1.2,
            12,
        )
        expect(updated.normalize((e) => e.vote).probability(isA)).toBeCloseTo(
            0.02 / 0.42,
            12,
        )
        expect(
            updated.normalize((e) => e.proposal).probability(isA),
        ).toBeCloseTo(0.3 / 1.5, 12)
    })

    it('conditions a view without discarding hypotheses from the original evidence', () => {
        const evidence = MoleHypothesisEvidence.forPlayers(
            ['A', 'B', 'C'],
            1,
        ).observe('raid', (h) => (isA(h) ? 0.8 : 0.2))
        const filtered = evidence.filter((h) => !h.includes('C'))
        expect(filtered.normalize((e) => e.raid).probability(isA)).toBeCloseTo(
            0.8,
            12,
        )
        expect(evidence.normalize((e) => e.raid).count()).toBe(3)
        expect(
            evidence
                .filter(() => false)
                .normalize((e) => e.raid)
                .count(),
        ).toBe(0)
    })

    it('recovers tiny likelihoods even after normalization underflows', () => {
        let evidence = MoleHypothesisEvidence.forPlayers(['A', 'B'], 1)
        for (let i = 0; i < 100; i++)
            evidence = evidence.observe('raid', (h) => (isA(h) ? 1e-10 : 1e-20))
        const skewed = evidence.normalize((e) => e.raid)
        expect(skewed.count()).toBe(2)
        expect(skewed.probability((h) => h.includes('B'))).toBe(0)
        for (let i = 0; i < 100; i++)
            evidence = evidence.observe('raid', (h) => (isA(h) ? 1e-20 : 1e-10))
        expect(evidence.normalize((e) => e.raid).probability(isA)).toBeCloseTo(
            0.5,
            9,
        )
    })

    it('rejects nonempty evidence with no positive mass', () => {
        const evidence = MoleHypothesisEvidence.forPlayers(
            ['A', 'B'],
            1,
        ).observe('proposal', () => 0)
        expect(() => evidence.normalize((e) => e.proposal)).toThrow(
            'Cannot normalize log weights',
        )
    })
})
