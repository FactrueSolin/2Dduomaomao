import { RULES, speedForRole, type Role } from './rules';

export interface Velocity {
  x: number;
  y: number;
}

/**
 * Physics-style movement: velocity accelerates toward the input direction
 * (reaching top speed in RULES.accelTimeSec), is clamped to the role's top
 * speed (times speedMult for haste/slow effects), and decays exponentially
 * with friction when there is no input. Pure function so the feel is
 * unit-testable; the client integrates it and resolves wall collisions
 * separately.
 */
export function stepVelocity(
  vel: Velocity,
  inputX: number,
  inputY: number,
  dt: number,
  role: Role,
  speedMult = 1,
): Velocity {
  const max = speedForRole(role) * speedMult;
  const accel = max / RULES.accelTimeSec;
  let { x, y } = vel;
  const len = Math.hypot(inputX, inputY);
  if (len > 0) {
    x += (inputX / len) * accel * dt;
    y += (inputY / len) * accel * dt;
    const sp = Math.hypot(x, y);
    if (sp > max) {
      x = (x / sp) * max;
      y = (y / sp) * max;
    }
  } else {
    const decay = Math.exp(-RULES.frictionPerSec * dt);
    x *= decay;
    y *= decay;
    if (Math.hypot(x, y) < 1) {
      x = 0;
      y = 0;
    }
  }
  return { x, y };
}
