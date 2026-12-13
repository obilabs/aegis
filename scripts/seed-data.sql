-- Seed default ticket types
INSERT INTO ticket_types (organization_id, name, description, icon, color, default_priority, requires_approval, requires_resolution, sla_response_minutes, sla_resolution_minutes, display_order)
SELECT o.id, v.name, v.description, v.icon, v.color, v.default_priority, v.requires_approval, v.requires_resolution, v.sla_response_minutes, v.sla_resolution_minutes, v.display_order
FROM organizations o,
(VALUES
  ('Incident', 'Unplanned interruption or degradation of service', 'alert-triangle', '#EF4444', 'medium', false, true, 60, 480, 1),
  ('Service Request', 'Formal request for something to be provided', 'shopping-cart', '#3B82F6', 'medium', false, true, 120, 1440, 2),
  ('Problem', 'Root cause of one or more incidents', 'search', '#8B5CF6', 'high', false, true, 240, 10080, 3),
  ('Change Request', 'Request to modify IT infrastructure or services', 'git-branch', '#F59E0B', 'medium', true, true, 480, 40320, 4)
) AS v(name, description, icon, color, default_priority, requires_approval, requires_resolution, sla_response_minutes, sla_resolution_minutes, display_order)
ON CONFLICT (organization_id, name) DO NOTHING;

-- Seed default ticket categories
INSERT INTO ticket_categories (organization_id, name, description, icon, display_order)
SELECT o.id, v.name, v.description, v.icon, v.display_order
FROM organizations o,
(VALUES
  ('General', 'General support requests', 'chat-bubble-left', 0),
  ('Hardware', 'Hardware issues and requests', 'computer-desktop', 1),
  ('Software', 'Software issues and requests', 'window', 2),
  ('Network', 'Network and connectivity', 'globe-alt', 3),
  ('Account', 'Account and access requests', 'user', 4),
  ('Email', 'Email and communication issues', 'envelope', 5),
  ('Security', 'Security incidents and concerns', 'shield-check', 6),
  ('Other', 'Other issues not covered', 'ellipsis-horizontal', 99)
) AS v(name, description, icon, display_order)
ON CONFLICT (organization_id, name) DO NOTHING;

-- Roles are created by setup (app/api/v1/setup/complete, from lib/roles.ts),
-- the one place roles are seeded.
