package com.example.raspisnoypoker

import android.Manifest
import android.annotation.SuppressLint
import android.content.pm.PackageManager
import android.net.Uri
import android.webkit.ValueCallback
import android.webkit.PermissionRequest
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import android.os.Bundle
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.view.View
import android.view.WindowManager

class MainActivity : ComponentActivity() {
    private lateinit var gameView: WebView
    private var pendingAudioRequest: PermissionRequest? = null
    private var pendingFileChooser: ValueCallback<Array<Uri>>? = null
    private val pickProfilePhoto = registerForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        pendingFileChooser?.onReceiveValue(if (uri != null) arrayOf(uri) else null)
        pendingFileChooser = null
    }
    private val requestAudioPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val request = pendingAudioRequest
        pendingAudioRequest = null
        if (request != null) {
            if (granted && ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) request.grant(request.resources.filter { it == PermissionRequest.RESOURCE_AUDIO_CAPTURE }.toTypedArray()) else request.deny()
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)

        gameView = WebView(this)
        gameView.setBackgroundColor(android.graphics.Color.rgb(10, 18, 14))
        gameView.settings.javaScriptEnabled = true
        gameView.settings.cacheMode = android.webkit.WebSettings.LOAD_NO_CACHE
        gameView.clearCache(true)
        gameView.settings.domStorageEnabled = true
        gameView.settings.databaseEnabled = true
        gameView.settings.useWideViewPort = true
        gameView.settings.loadWithOverviewMode = true
        gameView.settings.javaScriptCanOpenWindowsAutomatically = true
        gameView.settings.mediaPlaybackRequiresUserGesture = false
        gameView.webViewClient = WebViewClient()
        gameView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                pendingFileChooser?.onReceiveValue(null)
                pendingFileChooser = filePathCallback
                pickProfilePhoto.launch("image/*")
                return true
            }

            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    val trustedOrigin = request.origin.scheme == "https" && request.origin.host?.lowercase() == "mak0776.github.io"
                    val audioResources = request.resources.filter { it == PermissionRequest.RESOURCE_AUDIO_CAPTURE }
                    if (!trustedOrigin || audioResources.isEmpty()) {
                        request.deny()
                        return@runOnUiThread
                    }

                    if (ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                        request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
                    } else {
                        pendingAudioRequest?.deny()
                        pendingAudioRequest = request
                        requestAudioPermission.launch(Manifest.permission.RECORD_AUDIO)
                    }
                }
            }

            override fun onPermissionRequestCanceled(request: PermissionRequest) {
                if (pendingAudioRequest == request) pendingAudioRequest = null
            }
        }
        gameView.isFocusable = true
        gameView.isFocusableInTouchMode = true
        gameView.overScrollMode = View.OVER_SCROLL_NEVER
        setContentView(gameView)

        // Always fetch the current published game instead of restoring an old WebView page.
        // Build refresh marker: include latest web game changes in the Android package build.
        gameView.loadUrl("https://mak0776.github.io/raspisnoy-poker/?app=android&v=20261203")

        onBackPressedDispatcher.addCallback(this, object : androidx.activity.OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (gameView.canGoBack()) gameView.goBack() else finish()
            }
        })
    }

    override fun onSaveInstanceState(outState: Bundle) {
        gameView.saveState(outState)
        super.onSaveInstanceState(outState)
    }

    override fun onDestroy() {
        pendingAudioRequest?.deny()
        pendingAudioRequest = null
        pendingFileChooser?.onReceiveValue(null)
        pendingFileChooser = null
        gameView.destroy()
        super.onDestroy()
    }
}
