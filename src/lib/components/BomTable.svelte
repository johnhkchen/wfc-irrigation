<script lang="ts">
	/**
	 * The parts list: everything the plan asks you to buy, grouped the way a
	 * shopping trip is grouped, with a running count per group.
	 *
	 * "Copy as text" hands the same table to the clipboard tab-separated, which
	 * is what a spreadsheet, a note app, and a text message to the plumbing
	 * counter all understand.
	 */
	import type { BomLine } from '../irrigation/bom.ts';

	let { lines }: { lines: BomLine[] } = $props();

	/** Plain words for each category — never "BOM", never a part number. */
	const CATEGORY_WORDS: Record<BomLine['category'], string> = {
		head: 'Sprinklers',
		pipe: 'Pipe',
		fitting: 'Fittings',
		device: 'Timer, valves and drippers',
		'control-zone': 'Valve kits'
	};

	/** How a quantity reads: pipe and wire by the meter, everything else counted. */
	const amount = (quantity: number, unit: BomLine['unit']): string =>
		unit === 'm' ? `${quantity} m` : `${quantity}`;

	/** The list in the order it arrives, split into its categories. */
	const groups = $derived.by(() => {
		const seen: BomLine['category'][] = [];
		for (const line of lines) if (!seen.includes(line.category)) seen.push(line.category);
		return seen.map((category) => {
			const rows = lines.filter((line) => line.category === category);
			// A category can mix counted things with metered ones, so it gets one
			// subtotal per unit rather than one meaningless sum.
			const each = rows.filter((r) => r.unit === 'each').reduce((n, r) => n + r.quantity, 0);
			const metres = rows.filter((r) => r.unit === 'm').reduce((n, r) => n + r.quantity, 0);
			const parts: string[] = [];
			if (each > 0) parts.push(`${each} ${each === 1 ? 'piece' : 'pieces'}`);
			if (metres > 0) parts.push(`${metres} m`);
			return { category, rows, subtotal: parts.join(' · ') || '—' };
		});
	});

	/** Tab-separated, one row per part, the groups called out as they come. */
	function asText(): string {
		const out: string[] = ['Parts list', '', 'Part\tHow it is specified\tHow many'];
		for (const group of groups) {
			out.push('', CATEGORY_WORDS[group.category]);
			for (const row of group.rows) {
				out.push(`${row.item}\t${row.spec}\t${amount(row.quantity, row.unit)}`);
			}
			out.push(`Subtotal\t\t${group.subtotal}`);
		}
		return out.join('\n');
	}

	type CopyState = 'idle' | 'copied' | 'failed';
	let copyState = $state<CopyState>('idle');
	let resetTimer: ReturnType<typeof setTimeout> | undefined;

	async function copy(): Promise<void> {
		try {
			await navigator.clipboard.writeText(asText());
			copyState = 'copied';
		} catch {
			// Clipboard permission is the browser's to give; say so rather than
			// pretending the copy happened.
			copyState = 'failed';
		}
		clearTimeout(resetTimer);
		resetTimer = setTimeout(() => (copyState = 'idle'), 4000);
	}
</script>

<div class="clay-surface parts">
	<div class="head">
		<h3>Parts list</h3>
		<button class="clay-button copy" onclick={copy}>Copy as text</button>
		{#if copyState !== 'idle'}
			<span class="clay-chip status" role="status">
				{copyState === 'copied' ? '✓ copied' : '✕ could not copy'}
			</span>
		{/if}
	</div>

	{#if lines.length === 0}
		<p class="empty">Nothing to buy yet — the parts list fills in once the plan has hardware.</p>
	{:else}
		<table>
			<thead>
				<tr>
					<th scope="col">Part</th>
					<th scope="col">How it is specified</th>
					<th scope="col" class="num">How many</th>
				</tr>
			</thead>
			{#each groups as group (group.category)}
				<tbody>
					<tr class="group-row">
						<th scope="colgroup" colspan="3">{CATEGORY_WORDS[group.category]}</th>
					</tr>
					{#each group.rows as row (row.item)}
						<tr>
							<td>{row.item}</td>
							<td class="spec">{row.spec}</td>
							<td class="num">{amount(row.quantity, row.unit)}</td>
						</tr>
					{/each}
					<tr class="subtotal">
						<td colspan="2">Subtotal</td>
						<td class="num">{group.subtotal}</td>
					</tr>
				</tbody>
			{/each}
		</table>
	{/if}
</div>

<style>
	.parts {
		display: flex;
		flex-direction: column;
		gap: 0.8rem;
		padding: 1rem 1.1rem;
		color: var(--clay-ink);
	}

	.head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.6rem;
	}

	h3 {
		flex: 1;
		margin: 0;
		font-size: 1.1rem;
	}

	.copy {
		padding: 0.4em 1.1em;
		font-size: 0.85rem;
	}

	.status {
		padding: 0.3em 0.8em;
		font-size: 0.82rem;
		font-weight: 700;
	}

	table {
		width: 100%;
		border-collapse: collapse;
		font-size: 0.85rem;
	}

	th,
	td {
		padding: 0.35rem 0.5rem;
		text-align: left;
		vertical-align: top;
	}

	thead th {
		font-size: 0.72rem;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--clay-ink-soft);
	}

	.group-row th {
		padding-top: 0.8rem;
		font-size: 0.9rem;
	}

	.spec {
		color: var(--clay-ink-soft);
	}

	.num {
		text-align: right;
		white-space: nowrap;
	}

	.subtotal td {
		border-top: 1px solid var(--clay-border);
		font-weight: 700;
	}

	.empty {
		margin: 0;
		font-size: 0.88rem;
		color: var(--clay-ink-soft);
	}

	/* On paper: the list follows the cards, in ink on white, and the button goes. */
	@media print {
		.parts {
			padding: 1rem;
			border: 1px solid #000;
			border-radius: 0;
			background: #fff;
			box-shadow: none;
			color: #000;
		}
		.copy,
		.status {
			display: none;
		}
		th,
		td,
		.spec,
		thead th {
			color: #000;
		}
		.subtotal td {
			border-top: 1px solid #000;
		}
		tbody {
			break-inside: avoid;
		}
	}
</style>
