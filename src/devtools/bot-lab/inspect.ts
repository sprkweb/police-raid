import type { Hypothesis, MatchArtifacts } from './types'

export function inspectMatch(
    result: MatchArtifacts,
    filters: { seat?: number; events?: [number, number]; all?: boolean } = {},
): string {
    const { seat, all = false } = filters
    if (
        seat !== undefined &&
        (!Number.isInteger(seat) ||
            seat < 1 ||
            seat > result.manifest.config.bots.length)
    )
        throw new Error('seat must be a one-based roster index.')
    const [from, to] = filters.events ?? [
        1,
        Math.min(result.summary.eventCount, 20),
    ]
    if (
        !Number.isInteger(from) ||
        !Number.isInteger(to) ||
        from < 1 ||
        to < from ||
        to > result.summary.eventCount
    )
        throw new Error(
            `events must be an inclusive one-based range within 1:${result.summary.eventCount}.`,
        )
    const config =
        seat === undefined ? undefined : result.manifest.config.bots[seat - 1]
    const selectedModel =
        config?.algorithm === 'behavioral' && config.level > 0
            ? `level${config.level}:othersPrecision=${config.expectedOthersPrecision}`
            : undefined
    const limit = all ? Infinity : 5
    const n = (value: number) => value.toPrecision(5)
    const lines = [
        `Police Raid bot laboratory — seed ${result.manifest.config.seed}`,
        `${result.summary.winner} win; score police=${result.summary.scores.police}, moles=${result.summary.scores.moles}; ${result.summary.terminalReason}`,
        `Events ${from}:${to} inclusive of ${result.summary.eventCount}; decisions lead into event historyIndex+1.`,
        'True roles are offline ground truth in manifest.setup; police contexts contain only public identities.',
    ]
    function beliefs(label: string, hypotheses: Hypothesis[]) {
        lines.push(`  ${label} (${hypotheses.length} total):`)
        for (const h of [...hypotheses]
            .sort((a, b) => b.probability - a.probability)
            .slice(0, limit))
            lines.push(`    ${h.moles.join(',')}: p=${n(h.probability)}`)
        if (hypotheses.length > limit)
            lines.push('    … use --all to show every hypothesis.')
    }
    for (const row of result.trace) {
        if (row.type === 'public-event') {
            if (row.eventIndex < from || row.eventIndex > to) continue
            lines.push(
                `Event ${row.eventIndex}: ${row.event.kind} ${JSON.stringify(row.event)}`,
            )
        } else if (row.type === 'decision') {
            if (
                row.historyIndex + 1 < from ||
                row.historyIndex + 1 > to ||
                (seat !== undefined && row.seat !== seat)
            )
                continue
            lines.push(
                `Decision ${row.decision}: seat ${row.seat} ${row.actorId} ${row.algorithm} ${row.kind} → ${JSON.stringify(row.action)} (history 0:${row.historyIndex}, round ${row.context.currentRound})`,
            )
            lines.push(
                `  ${row.explanation ?? 'Action/context recorded; this algorithm has no behavioral utility/probability diagnostics.'}`,
            )
            if (row.alternatives) {
                lines.push(`  Alternatives (${row.alternatives.length} total):`)
                for (const alt of [...row.alternatives]
                    .sort((a, b) => b.utility - a.utility)
                    .slice(0, limit))
                    lines.push(
                        `    ${JSON.stringify(alt.action)} utility=${n(alt.utility)} p=${n(alt.probability)}`,
                    )
                if (row.alternatives.length > limit)
                    lines.push('    … use --all for all alternatives.')
            }
            if (row.beliefs) {
                lines.push(
                    `  Model ${row.beliefs.modelId}; fallback to level0=${row.beliefs.fallbackToLevel0}`,
                )
                beliefs('Common hypotheses', row.beliefs.common)
                beliefs(
                    `Actor-conditioned (${row.actorId} innocent)`,
                    row.beliefs.actorConditioned,
                )
            }
        } else {
            if (
                row.eventIndex < from ||
                row.eventIndex > to ||
                (seat !== undefined && row.modelId !== selectedModel)
            )
                continue
            lines.push(
                `Inference after event ${row.eventIndex}: ${row.modelId} [${row.source}], evidence history 0:${row.historyIndex} + event ${row.eventIndex}`,
            )
            beliefs('Before', row.before)
            beliefs('After', row.after)
            lines.push(
                `  Likelihood P(event|H) (${row.likelihoods.length} total):`,
            )
            for (const h of [...row.likelihoods]
                .sort((a, b) => b.likelihood - a.likelihood)
                .slice(0, limit)) {
                lines.push(`    ${h.moles.join(',')}: ${n(h.likelihood)}`)
                if (h.votes)
                    lines.push(
                        `      Voters: ${h.votes.map((v) => `${v.actorId}=${v.vote} p=${n(v.probability)}`).join('; ')}`,
                    )
            }
        }
    }
    if (!all)
        lines.push(
            'Default: first 20 events and top 5 rows per distribution. Use --events A:B --all for full detail.',
        )
    return lines.join('\n')
}
