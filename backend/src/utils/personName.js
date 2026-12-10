// Shared by User and ProviderAccessRequest: `name` is always derived from
// firstName + lastName so older code paths (message text, populate('name'),
// exports) keep working. Documents that only have a legacy `name` are split
// on the first space.
export function applyPersonName(doc) {
  if (!doc.firstName && doc.name) {
    const [first, ...rest] = doc.name.trim().split(/\s+/);
    doc.firstName = first;
    doc.lastName = rest.join(' ') || '-';
  }
  if (doc.firstName) doc.name = [doc.firstName, doc.lastName].filter(Boolean).join(' ');
}
