/**
 * SoulScribe features for patients:
 *   /api/journal-sessions   one journaling session per login (start at sign-in, end at sign-out)
 *   /api/threads            sessions -> threads -> entries with SoulScribe's reflections
 *   /api/wellbeing          emotional arc, session scoreboard, red zone check-in, support plan
 * Every route works on the caller's own data only.
 */
const express = require('express');
const authenticate = require('../middleware/authenticate');
const validate = require('../middleware/validate');
const { requireRole } = require('../middleware/authorize');
const { success } = require('../utils/apiResponse');
const journalSessionService = require('../services/journalSessionService');
const threadService = require('../services/threadService');
const wellbeingService = require('../services/wellbeingService');
const { checkInSchema, supportPlanSchema } = require('../schemas/wellbeing.schema');

const handle = (fn, status = 200) => async (req, res, next) => {
  try {
    return success(res, await fn(req), status);
  } catch (err) {
    next(err);
  }
};

const guard = [authenticate, requireRole('patient')];

const sessions = express.Router();
sessions.use(...guard);
sessions.post('/start', handle((req) => journalSessionService.start(req.user.uid), 201));
sessions.post('/end', handle((req) => journalSessionService.end(req.user.uid)));
sessions.get('/current', handle((req) => journalSessionService.current(req.user.uid)));

const threads = express.Router();
threads.use(...guard);
threads.get('/', handle((req) => threadService.timeline(req.user.uid)));
threads.get('/:threadId', handle((req) => threadService.getThread(req.user.uid, req.params.threadId)));

const wellbeing = express.Router();
wellbeing.use(...guard);
wellbeing.get('/arc', handle((req) => wellbeingService.arc(req.user.uid)));
wellbeing.get('/status', handle((req) => wellbeingService.status(req.user.uid)));
wellbeing.post('/check-in', validate(checkInSchema, 'body'), handle((req) => wellbeingService.checkIn(req.user.uid, req.body)));
wellbeing.get('/support-plan', handle((req) => wellbeingService.getSupportPlan(req.user.uid)));
wellbeing.put('/support-plan', validate(supportPlanSchema, 'body'), handle((req) => wellbeingService.setSupportPlan(req.user.uid, req.body)));

module.exports = { sessions, threads, wellbeing };
