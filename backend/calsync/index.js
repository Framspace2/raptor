// Calendari esterni: i connettori facoltativi sul motore comune.
const engine = require('./engine');
engine.register(require('./outlook'));
engine.register(require('./google'));
engine.register(require('./caldav'));
engine.register(require('./abbonamento'));
module.exports = engine;
