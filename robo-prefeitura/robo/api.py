"""Conversa do robô com o banco do Alexandre Alvarás: só pelas funções do robô, com o token como identificação."""

from __future__ import annotations

from typing import Any

import httpx

from .config import Settings


class ApiError(RuntimeError):
    def __init__(self, message: str, code: str | None = None, status: int | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.status = status

    @property
    def unauthorized(self) -> bool:
        return self.code == "28000"


class RobotApi:
    def __init__(self, settings: Settings, token: str | None = None, client: httpx.Client | None = None) -> None:
        self.settings = settings
        self.token = token
        self.client = client or httpx.Client(timeout=30)
        self._no_guides = False
        self._no_statement_list = False

    def _headers(self) -> dict[str, str]:
        key = self.settings.anon_key
        headers = {"apikey": key, "Content-Type": "application/json", "x-app-origin": "integracao"}
        if not key.startswith("sb_publishable_"):
            headers["Authorization"] = f"Bearer {key}"  # chave antiga (JWT anon)
        return headers

    def _rpc(self, name: str, payload: dict[str, Any]) -> Any:
        url = f"{self.settings.supabase_url}/rest/v1/rpc/{name}"
        try:
            r = self.client.post(url, json=payload, headers=self._headers())
        except httpx.HTTPError as exc:
            raise ApiError(f"Sem conexão com o banco do sistema ({exc.__class__.__name__}).") from exc
        if r.status_code >= 400:
            try:
                data = r.json()
            except ValueError:
                data = {}
            raise ApiError(data.get("message") or f"O banco recusou o pedido (HTTP {r.status_code}).", data.get("code"), r.status_code)
        return r.json() if r.content else None

    def _with_token(self, name: str, payload: dict[str, Any]) -> Any:
        if not self.token:
            raise ApiError("Robô sem token: ative este computador.", "28000")
        return self._rpc(name, {"p_token": self.token, **payload})

    # Ativação (sem token ainda).
    def activate(self, code: str, name: str, public_jwk: dict, token_hash: str) -> dict:
        return self._rpc("activate_portal_robot", {"p_code": code, "p_name": name, "p_public_key": public_jwk, "p_token_hash": token_hash})

    def hello(self) -> dict:
        """Nome, tributos aceitos e se este computador já tem a chave das senhas (key_ready, key_id, key)."""
        return self._with_token("robot_hello", {})

    # Chave das senhas entre computadores (o banco só repassa a cópia trancada).
    def pending_key_handoffs(self) -> list[dict]:
        """Computadores esperando a chave (só aparece para quem já tem a chave)."""
        return self._with_token("robot_pending_key_handoffs", {}) or []

    def give_key(self, robot_id: str, sealed_key: str) -> None:
        self._with_token("robot_give_key", {"p_robot_id": robot_id, "p_sealed": sealed_key})

    def take_key(self) -> dict | None:
        """A cópia que chegou para este computador: key_id, key (parte pública), sealed_key e from (quem mandou)."""
        return self._with_token("robot_take_key", {})

    def confirm_key(self, key_id: str) -> None:
        self._with_token("robot_confirm_key", {"p_key_id": key_id})

    def claim(self, kinds: tuple[str, ...] = ("consulta", "previa_guia", "emissao_guia", "extrato")) -> dict | None:
        """Próxima tarefa da fila: busca no extrato, prévia ou emissão da guia, ou extrato oficial (PDF).

        Banco ainda sem as guias (migração 0700 não aplicada): a função não aceita p_kinds. Aí o robô segue só
        com as buscas, como antes, em vez de parar."""
        if self._no_guides:
            return self._with_token("robot_claim_portal_job", {})
        try:
            return self._with_token("robot_claim_portal_job", {"p_kinds": list(kinds)})
        except ApiError as exc:
            if exc.code != "PGRST202":  # PostgREST: função com esses parâmetros não existe
                raise
            self._no_guides = True
            return self._with_token("robot_claim_portal_job", {})

    def step(self, job_id: str, step: str) -> bool:
        """Informa a etapa; devolve True se pediram para cancelar."""
        return bool(self._with_token("robot_portal_job_step", {"p_job_id": job_id, "p_step": step}))

    def finish(
        self,
        job_id: str,
        outcome: str,
        message: str | None = None,
        failed_step: str | None = None,
        registration: str | None = None,
        items: list[dict] | None = None,
        complete: bool | None = None,
    ) -> dict:
        return self._with_token(
            "robot_finish_portal_job",
            {
                "p_job_id": job_id,
                "p_outcome": outcome,
                "p_message": message,
                "p_failed_step": failed_step,
                "p_registration": registration,
                "p_items": items,
                "p_complete": complete,
            },
        )

    def finish_guide(
        self,
        job_id: str,
        outcome: str,
        message: str | None = None,
        failed_step: str | None = None,
        preview: dict | None = None,
        pdf_base64: str | None = None,
        file_name: str | None = None,
        checks: dict | None = None,
    ) -> dict:
        return self._with_token(
            "robot_finish_guide_job",
            {
                "p_job_id": job_id,
                "p_outcome": outcome,
                "p_message": message,
                "p_failed_step": failed_step,
                "p_preview": preview,
                "p_pdf_base64": pdf_base64,
                "p_file_name": file_name,
                "p_checks": checks,
            },
        )

    def finish_statement(
        self,
        job_id: str,
        outcome: str,
        message: str | None = None,
        failed_step: str | None = None,
        pdf_base64: str | None = None,
        file_name: str | None = None,
        checks: dict | None = None,
        registration: str | None = None,
        items: list[dict] | None = None,
        complete: bool | None = None,
    ) -> dict:
        """Fim do extrato. Com a lista de débitos lida na tela, o sistema também atualiza as taxas.

        Banco ainda sem essa atualização (função sem p_items): manda só o PDF, como antes, em vez de perder o extrato."""
        payload = {
            "p_job_id": job_id,
            "p_outcome": outcome,
            "p_message": message,
            "p_failed_step": failed_step,
            "p_pdf_base64": pdf_base64,
            "p_file_name": file_name,
            "p_checks": checks,
        }
        if items is None or self._no_statement_list:
            return self._with_token("robot_finish_statement_job", payload)
        try:
            return self._with_token(
                "robot_finish_statement_job", {**payload, "p_registration": registration, "p_items": items, "p_complete": complete}
            )
        except ApiError as exc:
            if exc.code != "PGRST202":  # PostgREST: função com esses parâmetros não existe
                raise
            self._no_statement_list = True
            return self._with_token("robot_finish_statement_job", payload)
