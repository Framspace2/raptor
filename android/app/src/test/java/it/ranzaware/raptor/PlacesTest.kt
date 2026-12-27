package it.ranzaware.raptor

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlacesTest {
    private val casa = Places.P("t1", "Innaffiare", "Casa", 45.4, 11.9, 200f, true)

    @Test fun `titolo o nome cambiati non rimettono l'avviso`() {
        assertTrue(Places.sameAlert(casa, casa.copy(title = "Annaffiare", name = "Casa mia")))
    }

    @Test fun `posto, raggio o verso cambiati lo rimettono`() {
        for (altro in listOf(casa.copy(lat = 45.5), casa.copy(lng = 12.0), casa.copy(radius = 500f), casa.copy(arrive = false)))
            assertFalse(Places.sameAlert(casa, altro))
    }
}
