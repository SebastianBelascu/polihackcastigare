"""A2UI v0.8 surfaces: the confirmation (standard catalog) and the forms the design agent chooses.

Wire contract: a2ui-project/a2ui specification/v0_8/json/server_to_client.json
and standard_catalog_definition.json. Client maps userAction to AG-UI ResumeEntry.

The agent never sends code or layout. It picks one component of the workshop catalog below and
fills the properties that catalog allows; anything else is dropped here, before the client.
"""

# The workshop's own A2UI catalog: the components the client can render and, for each, the
# properties the agent may set and the actions the client may send back.
CATALOG_ID = "furniture-workshop/a2ui-catalog/v1"
CATALOG = {
    "KitchenBrief": {"properties": {"note": "note"},
                     "actions": {"submitAction": "submit_kitchen", "skipAction": "skip"}},
    "WardrobeBrief": {"properties": {"note": "note", "furniture_type": "furnitureType"},
                      "actions": {"submitAction": "submit_brief", "skipAction": "skip"}},
    "PlacePicker": {"properties": {"note": "note", "request": "request"},
                    "actions": {"submitAction": "submit_place", "skipAction": "skip"}},
}


def agent_surface(surface_id: str, ui: dict | None) -> list[dict]:
    """The form chosen by the agent, as A2UI messages; nothing when it is not in the catalog."""
    entry = CATALOG.get((ui or {}).get("component"))
    if not entry:
        return []
    properties = {wire: {"literalString": ui[field]} for field, wire in entry["properties"].items()
                  if isinstance(ui.get(field), str) and ui[field]}
    properties.update({wire: {"name": name} for wire, name in entry["actions"].items()})
    return [
        {"surfaceUpdate": {"surfaceId": surface_id, "components": [
            {"id": "root", "component": {ui["component"]: properties}}]}},
        {"beginRendering": {"surfaceId": surface_id, "root": "root", "catalogId": CATALOG_ID}},
    ]


def confirmation_surface(interrupt_id: str, message: str, version_id: str) -> list[dict]:
    components = [
        {"id": "root", "component": {"Column": {
            "children": {"explicitList": ["message", "approve", "reject"]}}}},
        {"id": "message", "component": {"Text": {"text": {"literalString": message}}}},
    ]
    for action, label, approved in (("approve", "Confirmă modificarea", True),
                                     ("reject", "Cere altă propunere", False)):
        components.extend([
            {"id": action+"_label", "component": {"Text": {"text": {"literalString": label}}}},
            {"id": action, "component": {"Button": {
                "child": action+"_label", "primary": approved,
                "action": {"name": "resolve_design_confirmation", "context": [
                    {"key": "interrupt_id", "value": {"literalString": interrupt_id}},
                    {"key": "expected_version_id", "value": {"literalString": version_id}},
                    {"key": "approved", "value": {"literalBoolean": approved}},
                ]}}}},
        ])
    return [
        {"surfaceUpdate": {"surfaceId": interrupt_id, "components": components}},
        {"beginRendering": {"surfaceId": interrupt_id, "root": "root"}},
    ]
