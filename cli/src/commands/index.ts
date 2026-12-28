import type { Register } from '../core/context.js';
import { register as ci } from './ci.js';
import { register as deployments } from './deployments.js';
import { register as init } from './init.js';
import { register as keys } from './keys.js';
import { register as login } from './login.js';
import { register as recovery } from './recovery.js';
import { register as release } from './release.js';

export const commands: Register[] = [login, init, keys, release, deployments, ci, recovery];
