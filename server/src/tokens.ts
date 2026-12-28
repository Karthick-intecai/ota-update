/** Nest injection tokens for the app's shared services, provided by `AppModule.forRoot`. */
export const CONFIG = Symbol('CONFIG');
export const DB = Symbol('DB');
export const AUTH = Symbol('AUTH');
export const MAILER = Symbol('MAILER');
export const KEY_SAFE = Symbol('KEY_SAFE');
