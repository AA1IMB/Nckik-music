package com.nckik.music.core

import kotlinx.serialization.json.*
import org.junit.Test
import org.junit.Assert.*

class SearchCatalogTest {
    @Test fun golden() = verifyFixture("search-296") { operation, args ->
        if (operation == "requests") {
            val sources = fixtureJson.decodeFromJsonElement<List<String>>(args[0])
            val errors = fixtureJson.decodeFromJsonElement<List<String>>(args[1])
            val s = SearchSession<String>()
            s.reset("春", sources)
            sources.forEachIndexed { i, source -> s.finish(source, "songs", s.begin(source)!!, error = errors[i]) }
            val retry = s.begin(sources[2], action = "retry")
            val result = listOf(retry != null, s.begin(sources[0]) != null, s.page(sources[1])!!.error.isNotEmpty(),
                s.begin("bilibili") != null)
            s.reset()
            goldenJson(result + s.finish(sources[2], "songs", retry!!))
        } else {
            goldenJson(SearchCatalog.catalog(args[0].jsonPrimitive.content, args[1].jsonPrimitive.content,
                fixtureJson.decodeFromJsonElement(args[2]), args[3].jsonPrimitive.boolean))
        }
    }

    @Test fun navigation() {
        val s = SearchSession<String>()
        s.reset("甲", listOf("local"))
        val old = s.begin("local")!!
        s.reset("乙", listOf("local"))
        assertFalse(s.finish("local", "songs", old))
        s.kind = "artists"
        s.finish("local", s.kind, s.begin("local")!!, listOf("甲"), true)
        s.finish("local", s.kind, s.begin("local", action = "more")!!, listOf("乙"))
        s.push(130, "乙")
        s.push(20, "专辑")
        assertEquals("专辑", s.back()?.focus)
        assertEquals(SearchSession.Position("artists", 130, "乙"), s.back())
        assertEquals(2, s.page("local")?.offset)
        assertNull(s.begin("local"))
    }
}
