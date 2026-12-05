import express from 'express';

import {
  deleteCredentials,
  getKnownItems,
  getPlanChanges,
  getPlans,
  getPlanSheet,
  getRules,
  getServiceTypes,
  getStatus,
  postCredentials,
  postImport,
  postPlanChanges,
  postRules,
} from './pco.controller.js';
import { validatePcoCredentials, validatePcoImport, validatePcoRules } from './pco.validation.js';

export const router = express.Router();

router.get('/', getStatus);
router.get('/service-types', getServiceTypes);
router.get('/plans', getPlans);
router.get('/known-items', getKnownItems);
router.get('/plan-sheet', getPlanSheet);
router.get('/plan-changes', getPlanChanges);
router.post('/plan-changes', postPlanChanges);
router.get('/rules', getRules);
router.post('/rules', validatePcoRules, postRules);
router.post('/import', validatePcoImport, postImport);
router.post('/credentials', validatePcoCredentials, postCredentials);
router.delete('/credentials', deleteCredentials);
