// Demo data: two versions of a record-triggered flow, shaped like Tooling API `Flow.Metadata`
// (including the null / empty-array noise the API returns).

const value = (v) => ({
  stringValue: null, numberValue: null, booleanValue: null, elementReference: null,
  formulaExpression: null, dateValue: null, ...v,
});
const connector = (target) => (target ? { isGoTo: null, processMetadataValues: [], targetReference: target } : null);

export const v1 = {
  apiVersion: 60,
  label: 'Account Rating Updater',
  processType: 'AutoLaunchedFlow',
  status: 'Obsolete',
  description: null,
  processMetadataValues: [{ name: 'BuilderType', value: value({ stringValue: 'LightningFlowBuilder' }) }],
  start: {
    locationX: 50, locationY: 0, object: 'Account', triggerType: 'RecordAfterSave',
    recordTriggerType: 'CreateAndUpdate', connector: connector('Check_Revenue'), filters: [],
  },
  decisions: [
    {
      name: 'Check_Revenue', label: 'Check Revenue', locationX: 182, locationY: 323,
      defaultConnector: connector('Set_Cold'), defaultConnectorLabel: 'Default Outcome',
      rules: [
        {
          name: 'High_Revenue', label: 'High Revenue', conditionLogic: 'and',
          connector: connector('Set_Hot'),
          conditions: [
            { leftValueReference: '$Record.AnnualRevenue', operator: 'GreaterThan', rightValue: value({ numberValue: 1000000 }) },
          ],
        },
      ],
    },
  ],
  assignments: [
    {
      name: 'Set_Hot', label: 'Set Hot', locationX: 50, locationY: 431, connector: connector('Update_Account'),
      assignmentItems: [{ assignToReference: '$Record.Rating', operator: 'Assign', value: value({ stringValue: 'Hot' }) }],
    },
    {
      name: 'Set_Cold', label: 'Set Cold', locationX: 314, locationY: 431, connector: connector('Update_Account'),
      assignmentItems: [{ assignToReference: '$Record.Rating', operator: 'Assign', value: value({ stringValue: 'Cold' }) }],
    },
  ],
  recordUpdates: [
    { name: 'Update_Account', label: 'Update Account', locationX: 182, locationY: 623, inputReference: '$Record', filters: [] },
  ],
  formulas: [
    { name: 'RevenueLabel', dataType: 'String', expression: 'IF({!$Record.AnnualRevenue} > 1000000, "Big", "Small")' },
  ],
  variables: [],
};

export const v2 = {
  ...structuredClone(v1),
  status: 'Active',
  description: 'Adds a Warm tier',
  decisions: [
    {
      name: 'Check_Revenue', label: 'Check Revenue', locationX: 182, locationY: 323,
      defaultConnector: connector('Update_Account'), defaultConnectorLabel: 'Default Outcome',
      rules: [
        {
          name: 'High_Revenue', label: 'High Revenue', conditionLogic: 'and',
          connector: connector('Set_Hot'),
          conditions: [
            { leftValueReference: '$Record.AnnualRevenue', operator: 'GreaterThan', rightValue: value({ numberValue: 5000000 }) },
          ],
        },
        {
          name: 'Medium_Revenue', label: 'Medium Revenue', conditionLogic: 'and',
          connector: connector('Set_Warm'),
          conditions: [
            { leftValueReference: '$Record.AnnualRevenue', operator: 'GreaterThan', rightValue: value({ numberValue: 1000000 }) },
          ],
        },
      ],
    },
  ],
  assignments: [
    {
      name: 'Set_Hot', label: 'Set Hot', locationX: 10, locationY: 431, connector: connector('Update_Account'),
      assignmentItems: [{ assignToReference: '$Record.Rating', operator: 'Assign', value: value({ stringValue: 'Hot' }) }],
    },
    {
      name: 'Set_Warm', label: 'Set Warm', locationX: 182, locationY: 431, connector: connector('Update_Account'),
      assignmentItems: [{ assignToReference: '$Record.Rating', operator: 'Assign', value: value({ stringValue: 'Warm' }) }],
    },
  ],
  formulas: [
    { name: 'RevenueLabel', dataType: 'String', expression: 'IF({!$Record.AnnualRevenue} > 5000000, "Big", "Small")' },
  ],
};

const versions = [
  {
    Id: '301000000000002AAA', VersionNumber: 2, Status: 'Active', ProcessType: 'AutoLaunchedFlow',
    MasterLabel: 'Account Rating Updater', Description: 'Adds a Warm tier',
    LastModifiedDate: '2026-10-20T09:12:00.000+0000', LastModifiedBy: { Name: 'Demo Kullanıcı' },
  },
  {
    Id: '301000000000001AAA', VersionNumber: 1, Status: 'Obsolete', ProcessType: 'AutoLaunchedFlow',
    MasterLabel: 'Account Rating Updater', Description: null,
    LastModifiedDate: '2026-09-02T14:40:00.000+0000', LastModifiedBy: { Name: 'Demo Kullanıcı' },
  },
];

// Offline stand-in for SalesforceClient, used by diff.html?demo=1.
export function demoClient() {
  const metadata = { '301000000000001AAA': v1, '301000000000002AAA': v2 };
  return {
    resolveDefinitionId: async () => '300000000000001AAA',
    getDefinition: async () => ({ Id: '300000000000001AAA', DeveloperName: 'Account_Rating_Updater', MasterLabel: 'Account Rating Updater' }),
    listVersions: async () => versions,
    getFlowMetadata: async (id) => metadata[id],
  };
}
