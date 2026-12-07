package dev.pistudio.remote.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CreateNewFolder
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.pistudio.remote.app.AppLocals

/**
 * 绑定磁盘文件夹：逐级翻电脑上的目录，也能手输绝对路径 / 就地新建，
 * 选定即登记成电脑上的项目并直接开一个对话。
 */
@Composable
fun DirPickerScreen() {
    val store = AppLocals.store
    var history by remember { mutableStateOf(listOf<String>()) }
    var inputDialog by remember { mutableStateOf(false) }
    var mkdirDialog by remember { mutableStateOf<String?>(null) }
    val listing = store.dirListing
    val current = listing?.path ?: ""

    LaunchedEffect(Unit) {
        if (listing == null) store.loadDirs("")
    }

    fun enter(path: String) {
        history = history + (listing?.path ?: "")
        store.loadDirs(path)
    }

    fun back() {
        if (history.isEmpty()) {
            store.dirPicker = false
            return
        }
        val previous = history.last()
        history = history.dropLast(1)
        store.loadDirs(previous)
    }

    Column(
        Modifier
            .fillMaxSize()
            .background(Pi.Bg)
    ) {
        PiTopBar(
            title = "绑定磁盘文件夹",
            subtitle = listing?.path?.ifEmpty { "常用位置与盘符" } ?: "加载中",
            onBack = { back() },
            actions = {
                IconText(Icons.Filled.Search, "输入路径", { inputDialog = true })
                if (listing?.path?.isNotEmpty() == true) {
                    IconText(Icons.Filled.CreateNewFolder, "新建文件夹", { mkdirDialog = "" })
                }
            }
        )

        LazyColumn(
            Modifier
                .fillMaxSize()
                .weight(1f)
        ) {
            if (listing == null) {
                item { LoadingBlock() }
            } else {
                if (listing.entries.isEmpty()) {
                    item {
                        EmptyState(
                            icon = Icons.Filled.Folder,
                            title = "这里没有子文件夹",
                            hint = "可以直接把它绑定成项目。"
                        )
                    }
                }
                listing.entries.forEachIndexed { index, entry ->
                    item {
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .clickable { enter(entry.path) }
                                .padding(horizontal = 18.dp, vertical = 13.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Icon(
                                Icons.Filled.Folder,
                                null,
                                tint = Pi.Text3,
                                modifier = Modifier.size(19.dp)
                            )
                            Spacer(Modifier.width(12.dp))
                            Column(Modifier.weight(1f)) {
                                Text(
                                    entry.name,
                                    style = Pi.Body,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                                if (entry.hint.isNotEmpty()) {
                                    Text(entry.hint, style = Pi.Caption)
                                }
                            }
                        }
                        if (index < listing.entries.lastIndex) {
                            Box(
                                Modifier
                                    .fillMaxWidth()
                                    .padding(start = 18.dp)
                                    .height(0.5.dp)
                                    .background(Pi.Line)
                            )
                        }
                    }
                }
            }
            item { Spacer(Modifier.height(12.dp)) }
        }

        Column(
            Modifier
                .fillMaxWidth()
                .background(Pi.Bg)
                .padding(Pi.PagePad)
        ) {
            PrimaryButton(
                text = if (current.isEmpty()) "请先选一个文件夹" else "用这个文件夹：" + current,
                enabled = current.isNotEmpty(),
                onClick = {
                    store.createProject(current) { id ->
                        store.dirPicker = false
                        store.newSession(id)
                    }
                }
            )
        }
    }

    if (inputDialog) {
        InputDialog(
            title = "输入路径",
            label = "绝对路径，例如 E:\\work\\demo 或 /srv/code",
            initial = current,
            confirm = "前往",
            onConfirm = { path ->
                inputDialog = false
                if (path.isNotEmpty()) {
                    history = emptyList()
                    store.loadDirs(path)
                }
            },
            onDismiss = { inputDialog = false }
        )
    }

    mkdirDialog?.let {
        InputDialog(
            title = "新建文件夹",
            label = current,
            initial = "",
            confirm = "创建",
            onConfirm = { name ->
                mkdirDialog = null
                if (name.isNotEmpty()) store.makeDir(current, name)
            },
            onDismiss = { mkdirDialog = null }
        )
    }
}
