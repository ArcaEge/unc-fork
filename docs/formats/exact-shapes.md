# From exact shapes to triangles

[Fusion](fusion-brep.md), [Parasolid](parasolid.md) and [SolidWorks](solidworks.md) files describe a body in the same way: faces, each lying on a surface and bounded by loops of edges, each edge lying on a curve. This page has the formulas for those curves and surfaces, and how unc turns a face into triangles. It isn't about any one format. `crates/geometry` does the work.

Everything here is in centimetres. Parasolid's metres are multiplied by 100 first.

## The steps

For each body:

1. turn each edge into a run of points, once. Both faces beside it use the same points, so that no gap can open between them
2. for each face, join its edges' points into closed loops
3. work out where each loop point is on the surface, as two parameters (u, v)
4. make a region of the plane from the loops, and cut it into triangles
5. map the corners back through the surface, with its normal there
6. turn the triangles so that they face outwards

## Curves

| Curve | The point at t |
| --- | --- |
| line | P + t · D |
| circle, ellipse | C + A cos t + B sin t, where A and B are the two radii as vectors |
| helix | C + (A cos t + B sin t) · (1 + taper · t / 2π) + pitch · t / 2π |
| B-spline | below |

With an ellipse given as a centre, a normal N, a major radius vector A and a ratio, B = (N / \|N\|) × A · ratio.

### B-splines

A degree d, knots k₀ … kₙ₊d₊₁ with each one repeated as often as it counts, and n + 1 points P with weights w (1 where there are none). The range of t is from k at index d to k at index n + 1. Clamp t to it.

The point is Σ Nᵢ(t) wᵢ Pᵢ / Σ Nᵢ(t) wᵢ, where the d + 1 basis functions that aren't zero come from:

```
span: the largest s from d to n with k[s] <= t   (n when t is at the end)
N[0] = 1
for j = 1 … d:
    left[j]  = t − k[span + 1 − j]
    right[j] = k[span + j] − t
    saved = 0
    for r = 0 … j − 1:
        temp  = N[r] / (right[r + 1] + left[j − r])      (0 if that sum is 0)
        N[r]  = saved + right[r + 1] · temp
        saved = left[j − r] · temp
    N[j] = saved
```

N[i] belongs to the point span − d + i. A surface has this in both directions, and its point is the sum over both.

**Weights differ between formats.** The points in an ASM file are the real points, and have to be multiplied by the weight as above. The points in a Parasolid file are already multiplied, so divide by the weight once when reading.

### How many pieces

| Curve | Pieces |
| --- | --- |
| line | 1 |
| circle, ellipse, from Fusion | one for each 5°, from 2 to 96 |
| circle, ellipse, from Parasolid | one for each *step* below, from 2 to 720 |
| B-spline | one for each 7.5° that its control points turn through in all, and at least 24 (Fusion), or at least 6 for each point between 16 and 512 (Parasolid) |
| helix | one for each *step* of its radius |

The *step* for a radius r is 2 · acos(1 − 0.004 / r), which keeps the chord within 0.04 mm of the arc, held between 1.875° and 7.5°. For r up to 0.004 it is 7.5°.

Counting how far the **control points** turn, rather than samples of the curve, matters for threads. Sixteen samples of a helix, one a turn, make it look straight.

At least 16 is far too many for an edge of a knurl, which has tens of thousands of them, each a fraction of a millimetre long: one such part took 30 million points, and more than 4 GB. So where a B-spline's or an intersection's points are less than 0.05 mm apart (Parasolid), only those are kept that it takes to stay within 0.01 mm of them all and within a 2000th of each piece's length. Less strict than that, the knurl's narrow faces lose some of their area.

The first and the last point of an edge are its vertices, not the curve's own ends.

## Surfaces

Each has a formula from (u, v) to a point, and the way back. `a`, `b` and the axis `n` are unit vectors at right angles, with b = n × a. Where a file gives no `a`, any direction square to n will do.

| Surface | The point | Back from p, with q = p − C |
| --- | --- | --- |
| plane | C + u a + v b | u = q·a, v = q·b |
| cylinder, cone | C + v n + (r + s v)(a cos u + b sin u) | u = atan2(q·b, q·a), v = q·n |
| sphere | C + r cos v (a cos u + b sin u) + r sin v n | u = atan2(q·b, q·a), v = asin(q·n / r) |
| torus | C + (R + r cos v)(a cos u + b sin u) + r sin v n | u = atan2(q·b, q·a), v = atan2(q·n, √((q·a)² + (q·b)²) − R) |
| B-spline | as above, in both directions | by search, below |
| a line along a helix | below | |

s is a cone's slope: the sine over the cosine of its half angle, and 0 for a cylinder. u goes round for all but the plane, and v too for a torus.

The outward normals: n for a plane, q less its part along n (made a unit vector) less s · n for a cone, q for a sphere, and for a torus q less R times the unit vector towards p in the ring's plane. For the others it is the cross product of the two slopes.

**A cone is fitted to its boundary.** unc keeps the axis and finds the radius and the slope again by least squares over the boundary's points, r = radius + slope · v. That forgives a wrongly read angle. If all the points are at one height only the radius is fitted. If the fitted radius changes by less than 0.01% over the face it is a cylinder.

### Finding (u, v) on a B-spline surface

1. work out the surface at a grid of 17 × 17 parameters, or finer where it winds round
2. start from the grid point nearest to p
3. repeat up to 16 times: with S the surface's point, Su and Sv its slopes and r = p − S, solve

```
| Su·Su  Su·Sv | |du|   | r·Su |
| Su·Sv  Sv·Sv | |dv| = | r·Sv |
```

   add du and dv, clamp to the range, and stop when both are under a billionth of it

On a surface that winds past itself (a thread, a coil) the nearest grid point can be on the next turn. If the result is more than 0.01 mm from p, try other grid points, nearest first and well apart, and keep the best. unc tries up to a dozen.

A B-spline surface is **closed** in u if its two ends in u are the same points, all along v, to within a millionth of its size. It then goes round like a cylinder, and unc scales its u to run from 0 to 2π. It has a **pole** where one end of v is a single point for every u. The same with u and v the other way round.

### A line along a helix

A thread's flank: a straight line, `out` radii outwards and `along` centimetres along the axis for each unit of v, carried round a helix of radius \|A\| that rises h = pitch · n a turn.

```
S(t, v) = C + (A cos t + B sin t)(1 + taper · t/2π + v · out) + pitch · t/2π + v · along · n
```

Back from p: with x = q·A / A·A, y = q·B / B·B and z = q·n, the angle is t₀ = atan2(y, x), and g = √(x² + y²) − 1. The turn it is on comes from the height:

```
turns = (z − g · along/out) / (h − taper · along/out)
t     = t₀ + 2π · round(turns − t₀/2π)
v     = (g − taper · t/2π) / out
```

For a line that runs only along the axis (out is 0): turns = (z − along · m) / h, with m the middle of the line's range, and v = (z − h · t/2π) / along.

### Swept, spun and rolled surfaces

Parasolid has surfaces made from a curve. unc draws the curve as a run of points P₀ … Pₙ, takes the length s along it as u, and goes straight between points:

| Surface | The point |
| --- | --- |
| swept along D | P(u) + v D |
| spun about an axis | the point's height along the axis and distance from it, turned by v |
| a ball of radius r rolled along a spine | P(u) + r (x(u) cos v + y(u) sin v) |

For the last, x and y are a frame carried along the spine without twisting: start with any x square to the first direction T₀. At each next point take away the part of x along T, make it a unit vector again, and y = T × x. T at a point is the direction from the point before to the one after. On a closed spine the frame comes back turned by some angle. Share that out: turn each frame by its part of the way round times the angle, the other way.

**Which part of a rolled surface a face covers, and which way it faces**, both come from its loops. The spine's own direction and the frame are made up, so the flags in the file say nothing about them. For each loop point find the nearest point on the spine, the spine's direction T there and the angle v about it. Then:

1. sort all the angles. The widest gap between two neighbours, the one over the end counted too, is what the face leaves out. It starts at `low`, right after the gap, and goes on for `sweep` = 2π − gap
2. with the loops in order round the outside, sum over their points p with the next point p′:

```
outward −= ((p′ − p) · T) × (sweep/2 − ((v − low) mod 2π))
```

3. if `outward` is above zero the outside looks away from the spine. If it is below, it looks towards it, as on a fillet in an inner corner

Using the senses of the face and the surface here instead turns whole parts partly inside out, with volumes that are off by half.

(u, v) of a point is found by search from a grid, as for a B-spline.

## A face's region

### Loops as parameters

For each loop, find (u, v) of each point. In a parameter that goes round, add or take away 2π so that no step between neighbours is over half a turn. Then see how far it is from the last point back to the first: that says how many **turns** the loop makes round the surface. 0 for a hole in a cylinder's side, 1 or −1 for the cylinder's end.

A straight edge can be far from straight in the parameters, such as across a dome. Where the middle of a piece is off by more than 0.02 mm and 2% of its length, put the middle point in, and look at both halves again.

### Putting them together

| Loops | Region |
| --- | --- |
| none | the whole surface. Only a sphere or a torus can be so |
| none makes a turn | the one with the largest area in (u, v) is the outside, and the others are holes, each moved by whole turns to be over it |
| two or more make a turn | the band between the lowest and the highest in v |
| one makes a turn | from the loop to the **pole** on its left: a sphere's pole, a cone's tip, a spline's pole |

To lay out a loop that makes a turn, choose a u₀ and cut it there, so that it runs from u₀ to u₀ + 2π. Reverse one that runs backwards. Choose u₀ in the widest gap between the holes, so that no hole is cut.

With the band on a torus there are two: between the loops one way round, and the other way. The face is on the left of its loops, seen from outside.

**A ball with bites out of it**: when every loop on a sphere goes round clockwise as seen from outside, none of them is the outside. The face is the whole sphere less all of them. The same goes for a torus with holes drilled through it.

When a sphere's boundary comes close to a pole (within about 10°), unc turns the sphere's axes so that the poles are well clear of it. Which way round a pole an edge goes can't be told when it all but goes through it.

### Into triangles

A plane's region goes straight to an ear-clipping triangulation with holes. For a curved one:

1. cut the region's box into cells, each at most one *step* wide in each parameter that bends (7.5° for a sphere or a torus's ring by radius as above, and up to 15° round a torus's tube). A cylinder or a cone is cut only in u
2. clip the outside and the holes to each cell
3. triangulate each cell, and drop triangles with no area
4. map each corner with the surface's formula and normal

unc stops at 150,000 cells for a face and makes them larger instead. Clipping can go wrong where a hole crosses a cell's edge, so the area of all the triangles is compared with that of the region. If they differ by more than 0.5% the region is triangulated whole, and long triangles are halved until they are short enough.

## Which way it faces

**A loop runs anticlockwise about the outward normal, and a hole clockwise.** So the face is on the left of its edges, seen from outside. That holds in both kernels, and is the surest thing to go by.

In practice: with du and dv small steps in the two parameters, the outside is the side of du × dv if the outer loop runs anticlockwise in (u, v), and the other if it runs clockwise. For a B-spline surface check it in space too: the sum over the outer loop of the cross products of neighbouring points (Newell's method) must agree with the sum of the triangles' normals. If it doesn't, turn them all over. A spline's parameters can fold over or pinch to a point, and then the loop's direction in them is wrong.

A whole sphere or torus, and the choice between the two parts that a loop cuts one into, need the file's word on which side is out. Each format's page says where it is.

## When the surface isn't there

A face whose surface can't be read or worked out can still be filled from its edges. That is close, not exact:

1. fit a sphere to the boundary's points by least squares. If every point is within 1% of its radius from it, use the sphere. (The radius must not be over 20 times the boundary's size, or it is nearly flat and tells nothing.)
2. otherwise take the plane with the normal from Newell's method, through the middle of the points, and triangulate the loops in it
3. lift each triangle's inside, cut 4 × 4, off that plane: onto a sphere if one fits to within 15%, or else onto the quadratic z = ax² + bxy + cy² + dx + ey + f that fits the boundary best. Either way spread what it misses the boundary by inwards, weighted by 1 / distance⁴, so that the edges stay exact

## Checks worth making

- a boundary point must lie on its surface to within 0.01 mm. If not, the surface was misread
- an edge's vertices must lie on its curve
- a body's triangles must enclose a volume above zero. Below zero means it is inside out
- areas and volumes against any the file has
