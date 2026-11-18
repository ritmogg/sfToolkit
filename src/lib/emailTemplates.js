// Classic email templates across every folder, for the "search all folders" box on
// Setup → Classic Email Templates (the page itself lists one folder at a time). Read-only.

// UiType: 'Aloha' = Classic, 'SFX' = Lightning (those live elsewhere, so they're left out).
export const CLASSIC_TEMPLATES_SOQL = `SELECT Id, Name, DeveloperName, NamespacePrefix, FolderId, FolderName, TemplateType, Subject, Description, IsActive, LastModifiedDate, LastModifiedBy.Name
FROM EmailTemplate WHERE UiType != 'SFX' ORDER BY LastModifiedDate DESC`;

/** Plain objects the content script can search and render. */
export function toTemplate(rec) {
  return {
    id: rec.Id,
    name: rec.Name,
    apiName: `${rec.NamespacePrefix ? `${rec.NamespacePrefix}__` : ''}${rec.DeveloperName}`,
    folderId: rec.FolderId ?? null,
    folder: rec.FolderName ?? null,
    type: rec.TemplateType ?? null,
    subject: rec.Subject ?? null,
    description: rec.Description ?? null,
    active: rec.IsActive !== false,
    modified: rec.LastModifiedDate ?? null,
    by: rec.LastModifiedBy?.Name ?? null,
  };
}

export async function classicTemplates(client) {
  return (await client.query(CLASSIC_TEMPLATES_SOQL.replace(/\s+/g, ' '))).map(toTemplate);
}
