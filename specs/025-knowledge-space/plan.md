# Design

Keep the existing dark observatory palette, evidence colors, inspector and graph provenance. Store real XYZ coordinates and project them through a yaw/pitch perspective camera into the existing SVG. Depth scaling, muted distant edges and spherical node lighting make rotation legible. There is no reference plane or dotted background in 3D. A 2D switch preserves the old flat layout.

Put pure projection, inverse drag and spring/damping simulation in knowledge-space.js. Keep graph composition independent. The controller uses one requestAnimationFrame loop capped near 30fps, clamps elapsed time after interruptions and updates existing SVG elements without rebuilding the inspector. Pointer capture handles dragging and release. Reduced-motion, page visibility, intersection visibility and disposal govern the loop. No decorative particles or invented graph edges.

Use knowledge-space-state.js for validated, versioned, bounded browser-local geometry; knowledge-network-view.js owns interaction and lifetime. Save after manual controls, page hide, visibility loss and unmount. Restore by account/group scope supplied by app.js, retaining only IDs in the current graph. Separate 2D/3D cameras, but always reopen 3D with motion enabled (subject to reduced motion). No API or database changes.

Trade-off: SVG projection fits the existing 200-node/500-edge cap and retains keyboard access without installing a 3D engine. It provides a spatial interactive graph, not volumetric surfaces or GPU rendering for thousands of nodes. The existing cap remains explicit.

Verification: projection/inverse properties, finite stable simulation, pinned nodes and immutable graph fixtures; existing graph/server regressions; build/syntax checks; actual browser rotation, node drag, motion pause/resume, filters, selection, 2D fallback, navigation cleanup and responsive inspection. Restart only the host admin on the same port if the new static module route requires it.
