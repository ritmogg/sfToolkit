// English dictionary, split by area so parallel work doesn't collide. Later files win on
// duplicate keys; tests/i18n.test.js flags keys translated differently in two files.
import core from './core.js';
import panel from './panel.js';
import changeSet from './changeSet.js';
import data from './data.js';
import metadata from './metadata.js';
import compare from './compare.js';
import org from './org.js';
import labels from './labels.js';
import ops from './ops.js';
import userImpact from './userImpact.js';
import hardcodedIds from './hardcodedIds.js';
import apiVersions from './apiVersions.js';
import fieldFill from './fieldFill.js';

export const AREAS = { core, panel, changeSet, data, metadata, compare, org, labels, ops, userImpact, hardcodedIds, apiVersions, fieldFill };
export default Object.assign({}, ...Object.values(AREAS));
