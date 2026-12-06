"""A2UI v0.8 standard-catalog confirmation surface; no generated code or arbitrary actions.

Wire contract: a2ui-project/a2ui specification/v0_8/json/server_to_client.json
and standard_catalog_definition.json. Client maps userAction to AG-UI ResumeEntry.
"""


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
