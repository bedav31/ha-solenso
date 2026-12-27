
"""Mise à disposition des cartes Lovelace livrées avec l'intégration."""

from __future__ import annotations

import hashlib
import logging
from pathlib import Path
from typing import Any

from homeassistant.core import HomeAssistant

_LOGGER = logging.getLogger(__name__)

FRONTEND_DIR = Path(__file__).parent

CARDS = [
    {
        "file": FRONTEND_DIR / "solenso-card.js",
        "url": "/solenso/solenso-card.js",
        "key": "solenso_card_registered",
    },
    {
        "file": FRONTEND_DIR / "solenso-card-colors.js",
        "url": "/solenso/solenso-card-colors.js",
        "key": "solenso_card_colors_registered",
    },
    {
        "file": FRONTEND_DIR / "solenso-panels-card.js",
        "url": "/solenso/solenso-panels-card.js",
        "key": "solenso_panels_card_registered",
    },
]


def _resources(hass: HomeAssistant) -> Any | None:
    """Collection des ressources Lovelace en mode stockage."""
    resources = getattr(hass.data.get("lovelace"), "resources", None)
    if resources is None or not hasattr(resources, "async_create_item"):
        return None
    return resources


async def _async_set_resource(
    hass: HomeAssistant, card_url: str, url: str
) -> bool:
    """Créer ou mettre à jour une ressource Lovelace."""
    resources = _resources(hass)
    if resources is None:
        return False

    if not getattr(resources, "loaded", True):
        await resources.async_load()
        resources.loaded = True

    ours = [
        item for item in resources.async_items()
        if str(item.get("url", "")).split("?")[0] == card_url
    ]

    if not ours:
        await resources.async_create_item(
            {"res_type": "module", "url": url}
        )
        return True

    first, *duplicates = ours

    if first.get("url") != url or first.get("type") != "module":
        await resources.async_update_item(
            first["id"], {"res_type": "module", "url": url}
        )

    for item in duplicates:
        await resources.async_delete_item(item["id"])

    return True


async def async_register_card(hass: HomeAssistant, version: str) -> None:
    """Enregistrer automatiquement les deux cartes Solenso."""
    from homeassistant.components.frontend import (
        DATA_EXTRA_MODULE_URL,
        add_extra_js_url,
    )
    from homeassistant.components.http import StaticPathConfig

    if hass.http is None or DATA_EXTRA_MODULE_URL not in hass.data:
        return

    for card in CARDS:
        if hass.data.get(card["key"]):
            continue

        card_file = card["file"]
        card_url = card["url"]

        try:
            if not card_file.is_file():
                _LOGGER.warning("Fichier de carte absent : %s", card_file)
                continue

            await hass.http.async_register_static_paths(
                [
                    StaticPathConfig(
                        card_url,
                        str(card_file),
                        cache_headers=False,
                    )
                ]
            )

            digest = await hass.async_add_executor_job(
                lambda f=card_file: hashlib.sha256(
                    f.read_bytes()
                ).hexdigest()[:8]
            )

            url = f"{card_url}?v={version}-{digest}"

            if not await _async_set_resource(hass, card_url, url):
                add_extra_js_url(hass, url)

            hass.data[card["key"]] = True

        except Exception:
            _LOGGER.warning(
                "Impossible de proposer la carte Solenso : %s",
                card_url,
                exc_info=True,
            )


async def async_unregister_card(hass: HomeAssistant) -> None:
    """Retirer les ressources des deux cartes à la suppression."""
    resources = _resources(hass)
    if resources is None:
        return

    try:
        for item in list(resources.async_items()):
            item_url = str(item.get("url", "")).split("?")[0]

            if any(item_url == card["url"] for card in CARDS):
                await resources.async_delete_item(item["id"])

    except Exception:
        _LOGGER.debug(
            "Ressources des cartes non retirées",
            exc_info=True,
        )
