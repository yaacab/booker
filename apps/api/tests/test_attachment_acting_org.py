import pytest

from booker_api.config import settings
from booker_api.models import DealAttachment
from tests.conftest import auth_header, register
from tests.test_attachments import MINIMAL_PDF
from tests.test_offers import setup_negotiation


@pytest.mark.parametrize(
    ("customer_role", "supplier_role"),
    [("viewer", "manager"), ("manager", "viewer")],
)
def test_upload_requires_writer_for_selected_deal_organization(
    client, tmp_path, monkeypatch, customer_role, supplier_role
):
    monkeypatch.setattr(settings, "upload_dir", str(tmp_path / "uploads"))
    ctx = setup_negotiation(client)
    actor = register(
        client,
        f"dual-attachment-{customer_role}-{supplier_role}@booker.test",
        "Dual attachment actor",
    )
    memberships = (
        (ctx["cust_org"]["id"], customer_role, ctx["customer"]),
        (ctx["artist_org"]["id"], supplier_role, ctx["owner"]),
    )
    for org_id, role, inviter in memberships:
        added = client.post(
            f"/orgs/{org_id}/members",
            json={"user_id": actor["user_id"], "role": role},
            headers=auth_header(inviter["token"]),
        )
        assert added.status_code == 200, added.text

    viewer_org = next(org_id for org_id, role, _ in memberships if role == "viewer")
    manager_org = next(org_id for org_id, role, _ in memberships if role == "manager")
    outsider = register(client, "attachment-unrelated@booker.test", "Other owner")
    other_org = client.post(
        "/orgs",
        json={"name": "Unrelated attachment org", "kind": "customer"},
        headers=auth_header(outsider["token"]),
    )
    assert other_org.status_code == 200, other_org.text

    path = f"/bookings/{ctx['booking_id']}/attachments"
    files = {"file": ("brief.pdf", MINIMAL_PDF, "application/pdf")}
    for org_id, expected_status in ((viewer_org, 403), (other_org.json()["id"], 409)):
        denied = client.post(
            path,
            files=files,
            headers={**auth_header(actor["token"]), "X-Booker-Org": org_id},
        )
        assert denied.status_code == expected_status, denied.text

    with client.app.state.SessionLocal() as db:
        assert db.query(DealAttachment).count() == 0

    for headers in (
        {**auth_header(actor["token"]), "X-Booker-Org": manager_org},
        auth_header(actor["token"]),
    ):
        allowed = client.post(path, files=files, headers=headers)
        assert allowed.status_code == 200, allowed.text
        assert allowed.json()["scan_status"] == "quarantined"

    with client.app.state.SessionLocal() as db:
        assert db.query(DealAttachment).count() == 2


def test_upload_requires_acting_org_when_user_can_write_for_both_deal_parties(
    client, tmp_path, monkeypatch
):
    monkeypatch.setattr(settings, "upload_dir", str(tmp_path / "uploads"))
    ctx = setup_negotiation(client)
    actor = register(client, "dual-writer-attachment@booker.test", "Dual writer")
    for org_id, inviter in (
        (ctx["cust_org"]["id"], ctx["customer"]),
        (ctx["artist_org"]["id"], ctx["owner"]),
    ):
        added = client.post(
            f"/orgs/{org_id}/members",
            json={"user_id": actor["user_id"], "role": "manager"},
            headers=auth_header(inviter["token"]),
        )
        assert added.status_code == 200, added.text

    path = f"/bookings/{ctx['booking_id']}/attachments"
    files = {"file": ("brief.pdf", MINIMAL_PDF, "application/pdf")}
    ambiguous = client.post(path, files=files, headers=auth_header(actor["token"]))
    assert ambiguous.status_code == 409, ambiguous.text
    assert ambiguous.json()["detail"] == "Выберите действующую организацию"
    with client.app.state.SessionLocal() as db:
        assert db.query(DealAttachment).count() == 0

    allowed = client.post(
        path,
        files=files,
        headers={
            **auth_header(actor["token"]),
            "X-Booker-Org": ctx["cust_org"]["id"],
        },
    )
    assert allowed.status_code == 200, allowed.text
    assert allowed.json()["scan_status"] == "quarantined"
