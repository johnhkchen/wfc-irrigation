/**
 * The sample property: a 30 x 20 m suburban lot with a front lawn split by a
 * walk, an L-shaped back lawn wrapping a patio, four tree wells, and a long
 * skinny bed running down the west fence — the mix of shapes a human finds
 * tedious to lay out by hand.
 *
 * Coordinates in meters, y down (see types.ts). North = top of screen.
 */
import type { Hydrozone, Plot, Yard } from '../types';
import { circleRing, rectRing } from '../geometry';

const plots: Plot[] = [
	// Hardscape first (so renderers can paint it underneath).
	{ id: 'house', name: 'House', kind: 'structure', ring: rectRing(10, 6.5, 12, 7.5) },
	{ id: 'driveway', name: 'Driveway', kind: 'paving', ring: rectRing(22.5, 0, 4, 6.5) },
	{ id: 'front-walk', name: 'Front walk', kind: 'paving', ring: rectRing(15.4, 0, 1.2, 6.5) },
	{ id: 'patio', name: 'Patio', kind: 'paving', ring: rectRing(16, 14, 6, 3.2) },

	// Lawns.
	{
		id: 'front-lawn-w',
		name: 'Front lawn (west)',
		kind: 'lawn',
		ring: rectRing(2, 0.8, 13.4, 5.4)
	},
	{
		id: 'front-lawn-e',
		name: 'Front lawn (east)',
		kind: 'lawn',
		ring: rectRing(16.6, 0.8, 5.7, 5.4)
	},
	{
		id: 'back-lawn',
		name: 'Back lawn',
		kind: 'lawn',
		// U-shape: full width across the back, notched where the patio sits.
		ring: [
			[2.4, 14.6],
			[16, 14.6],
			[16, 17.2],
			[22, 17.2],
			[22, 14.6],
			[29, 14.6],
			[29, 19.4],
			[2.4, 19.4]
		]
	},

	// The long skinny drip bed along the west fence.
	{
		id: 'fence-bed',
		name: 'Fence bed',
		kind: 'bed',
		ring: rectRing(0.4, 1, 1.2, 18),
		raisedCm: 30
	},

	// Tree wells (1.6 m diameter).
	{ id: 'tree-1', name: 'Maple (front)', kind: 'tree-well', ring: circleRing([28, 3.2], 0.8) },
	{
		id: 'tree-2',
		name: 'Crepe myrtle (east)',
		kind: 'tree-well',
		ring: circleRing([27.5, 10.5], 0.8)
	},
	{ id: 'tree-3', name: 'Olive (west)', kind: 'tree-well', ring: circleRing([5.5, 10.5], 0.8) },
	{ id: 'tree-4', name: 'Fig (back)', kind: 'tree-well', ring: circleRing([26, 18], 0.8) }
];

export const sampleYard: Yard = {
	id: 'sample-yard',
	name: 'Sample yard',
	size: [30, 20],
	plots,
	poc: [22.4, 6.8], // spigot at the house's front-east corner
	supplyLpm: 30,
	soil: 'loam'
};

/** The starting zone assignment — the user can regroup plots from here. */
export const sampleZones: Hydrozone[] = [
	{
		id: 'z-front',
		name: 'Front lawn',
		method: 'spray',
		plotIds: ['front-lawn-w', 'front-lawn-e'],
		regimen: { minutes: 15, runsPerWeek: 3 }
	},
	{
		id: 'z-back',
		name: 'Back lawn',
		method: 'spray',
		plotIds: ['back-lawn'],
		regimen: { minutes: 15, runsPerWeek: 3 }
	},
	{
		id: 'z-bed',
		name: 'Fence bed',
		method: 'drip',
		plotIds: ['fence-bed'],
		regimen: { minutes: 45, runsPerWeek: 3 }
	},
	{
		id: 'z-trees',
		name: 'Trees',
		method: 'drip',
		plotIds: ['tree-1', 'tree-2', 'tree-3', 'tree-4'],
		regimen: { minutes: 60, runsPerWeek: 2 }
	}
];
