import csv
from io import StringIO
from uuid import UUID

from fastapi.testclient import TestClient

from app.qa.llm import LLMResponse, ReplyOutcome
from tests.conftest import USER_A_ID
from tests.test_google_maps_ingestion import request_collection
from tests.test_google_maps_ingestion import source as source
from tests.test_ingestion_submission import source_targets as source_targets
from tests.test_review_dataset_integration import (
    ask,
    create_target,
    ingest,
    review_rows,
)
from tests.test_target_workflow import database as database


def test_complete_action_tracker_workflow_across_sessions(
    client, database, source_targets, source, fake_llm, make_token
):
    (owner, target), (other, foreign) = source_targets
    sibling = create_target(client, owner, "Another cafe")
    for headers, unrelated in ((owner, sibling), (other, foreign)):
        result = ingest(
            client, headers, unrelated, "rating,review_text\n3,Other review"
        )
        assert result["persisted_count"] == 1

    base = f"/api/targets/{target}"
    actions = f"{base}/actions"
    sibling_actions = f"/api/targets/{sibling}/actions"
    foreign_actions = f"/api/targets/{foreign}/actions"
    source.collect.return_value = [
        {
            "review_text": "The pickup signs were hard to see.",
            "rating": 3,
            "review_date": "2026-11-05",
        },
        {"review_text": "", "rating": 2},
        {"review_text": "The pickup shelf was helpful.", "rating": 5},
    ]
    assert request_collection(client, owner, target).json()["persisted_count"] == 3
    initial_reviews = review_rows(client, owner, target)
    by_rating = {row["rating"]: row for row in initial_reviews}
    dated, rating_only = by_rating[3], by_rating[2]
    linked = [row for row in initial_reviews if row["id"] != by_rating[5]["id"]]

    created = client.post(actions, headers=owner, json={"title": "Improve pickup"})
    assert created.status_code == 201
    action_id = created.json()["id"]
    action_path = f"{actions}/{action_id}"
    evidence = f"{action_path}/reviews"
    unlink = f"{evidence}/{dated['id']}"
    assert created.json()["status"] == "open"
    assert client.get(evidence, headers=owner).json() == []

    sibling_action = client.post(
        sibling_actions, headers=owner, json={"title": "Sibling task"}
    )
    foreign_action = client.post(
        foreign_actions, headers=other, json={"title": "Other owner's task"}
    )
    assert sibling_action.status_code == foreign_action.status_code == 201
    attached = client.post(
        evidence, headers=owner, json={"review_ids": [row["id"] for row in linked]}
    )
    assert attached.status_code == 200
    assert client.get(evidence, headers=owner).json() == linked
    update = {
        "title": "Replace pickup signs",
        "description": "Use larger lettering.",
        "priority": "high",
        "status": "in_progress",
    }
    edited = client.patch(action_path, headers=owner, json=update)
    assert edited.status_code == 200
    assert all(edited.json()[key] == value for key, value in update.items())

    fake_llm.respond_with(
        LLMResponse(
            ReplyOutcome.ANSWERED,
            "Customers mentioned the pickup signs.",
            (UUID(dated["id"]),),
            (UUID(by_rating[5]["id"]),),
        )
    )
    answer = ask(client, owner, target, "What do reviewers say about pickup?")
    assert answer.status_code == 200
    assert answer.json()["evidence"][0]["review_id"] == dated["id"]
    assert answer.json()["has_matching_reviews"] is True

    # Refresh and evidence operations must not reset the task or its links.
    source.collect.return_value = [
        {"review_text": "The new signs are clear.", "rating": 4}
    ]
    assert request_collection(client, owner, target).json()["persisted_count"] == 1
    for caller, status in (({}, 401), ({**other, "X-Owner-Id": USER_A_ID}, 404)):
        for method, path, body in (
            ("GET", actions, None),
            ("GET", evidence, None),
            ("POST", actions, {"title": "Unauthorized task"}),
            ("POST", evidence, {"review_ids": [by_rating[5]["id"]]}),
            ("PATCH", action_path, {"status": "done"}),
            ("DELETE", unlink, None),
            ("DELETE", action_path, None),
        ):
            denied = client.request(method, path, headers=caller, json=body)
            assert denied.status_code == status
    assert (
        client.get(f"{sibling_actions}/{action_id}/reviews", headers=owner).status_code
        == 404
    )
    assert client.get(foreign_actions, headers=other).json() == [foreign_action.json()]

    # Reopen with a different bearer and independent request client.
    new_session = {
        "Authorization": f"Bearer {make_token(jti='reopened-action-tracker')}"
    }
    assert new_session != owner
    with TestClient(client.app) as reopened:
        assert reopened.get(base, headers=new_session).status_code == 200
        assert reopened.get(sibling_actions, headers=new_session).json() == [
            sibling_action.json()
        ]
        listed = reopened.get(
            actions, headers=new_session, params={"status": "in_progress"}
        )
        assert listed.status_code == 200
        assert [row["id"] for row in listed.json()] == [action_id]
        assert listed.json()[0]["description"] == update["description"]
        assert reopened.get(evidence, headers=new_session).json() == linked
        assert (
            reopened.patch(
                action_path, headers=new_session, json={"status": "done"}
            ).json()["status"]
            == "done"
        )
        assert reopened.delete(unlink, headers=new_session).status_code == 204
        assert reopened.get(evidence, headers=new_session).json() == [rating_only]
        assert reopened.delete(action_path, headers=new_session).status_code == 204
        assert reopened.get(actions, headers=new_session).json() == []
        assert reopened.get(evidence, headers=new_session).status_code == 404

        reviews = review_rows(reopened, new_session, target)
        assert len(reviews) == 4 and all(row in reviews for row in initial_reviews)
        filtered = reopened.get(
            f"{base}/reviews",
            headers=new_session,
            params={"start_date": "2026-11-05", "min_rating": 3},
        )
        assert filtered.json() == [dated]
        history = reopened.get(f"{base}/questions", headers=new_session)
        assert history.json()[0]["evidence"][0]["review_id"] == dated["id"]
        matches = reopened.get(
            f"{base}/questions/{answer.json()['id']}/matching-reviews",
            headers=new_session,
        )
        assert matches.json()["total"] == 2

        csv_export = reopened.get(f"{base}/reviews/export.csv", headers=new_session)
        assert csv_export.status_code == 200
        exported = {row["id"]: row for row in csv.DictReader(StringIO(csv_export.text))}
        assert len(exported) == 4
        assert exported[dated["id"]]["review_date"] == "2026-11-05"
        assert (
            exported[rating_only["id"]]["review_text"]
            == exported[rating_only["id"]]["review_date"]
            == ""
        )
        report = reopened.get(f"{base}/export.md", headers=new_session)
        assert report.status_code == 200
        assert "**Supporting reviews**" in report.text
        assert dated["review_text"] in report.text
        assert "Other review" not in report.text
