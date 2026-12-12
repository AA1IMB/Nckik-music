package com.nckik.music.ui.components

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.dp
import com.nckik.music.storage.AccountAvatarLoader
import com.nckik.music.storage.AccountProfile
import com.nckik.music.storage.MusicSourceId
import com.nckik.music.ui.theme.LocalNckikTheme

@Composable
internal fun AccountAvatar(source: MusicSourceId, profile: AccountProfile?, ink: Color) {
    val tokens = LocalNckikTheme.current
    val url = profile?.takeIf { it.loggedIn }?.avatarUrl.orEmpty()
    var avatar by remember(url) { mutableStateOf<ImageBitmap?>(null) }
    LaunchedEffect(url) {
        if (url.isNotBlank()) avatar = AccountAvatarLoader.load(url)?.asImageBitmap()
    }
    Box(Modifier.size(36.dp), contentAlignment = Alignment.Center) {
        Box(
            Modifier.fillMaxSize().clip(CircleShape).background(ink.copy(alpha = .10f)),
            contentAlignment = Alignment.Center,
        ) {
            val image = avatar
            if (image != null) {
                Image(image, contentDescription = null, modifier = Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
            } else {
                Text(source.shortBadge, style = MaterialTheme.typography.labelLarge, color = ink)
            }
            Box(Modifier.fillMaxSize().border(1.dp, ink.copy(alpha = .25f), CircleShape))
        }
        if (profile?.loggedIn == true && avatar == null) {
            Box(Modifier.align(Alignment.BottomEnd).size(8.dp).background(tokens.ac, CircleShape)
                .border(1.dp, tokens.panel, CircleShape))
        }
    }
}
