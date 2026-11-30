import logging

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api import actions, health, me, questions, targets
from app.auth.tokens import TokenVerifier
from app.config import Settings, get_settings
from app.qa.llm import LLMClient, UnconfiguredLLMClient
from app.qa.openai_provider import configured_client


def create_app(
    settings: Settings | None = None,
    token_verifier: TokenVerifier | None = None,
    llm_client: LLMClient | None = None,
) -> FastAPI:
    settings = settings or get_settings()
    logging.basicConfig(level=logging.INFO)

    app = FastAPI(
        title="ReviewLens AI API",
        docs_url="/docs" if settings.environment != "production" else None,
        redoc_url=None,
    )
    app.state.settings = settings
    app.state.token_verifier = token_verifier or TokenVerifier.for_supabase(
        settings.supabase_jwks_url,
        settings.supabase_auth_issuer,
        settings.supabase_publishable_key,
    )
    if llm_client is not None:
        app.state.llm_client = llm_client
    elif settings.openai_api_key is not None:
        app.state.llm_client = configured_client(settings)
    else:
        app.state.llm_client = UnconfiguredLLMClient()
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=["Content-Disposition"],
    )
    app.include_router(health.router)
    app.include_router(me.router)
    app.include_router(targets.router)
    app.include_router(questions.router)
    app.include_router(actions.router)
    return app
