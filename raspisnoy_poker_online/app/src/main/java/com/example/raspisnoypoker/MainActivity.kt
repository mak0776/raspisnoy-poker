package com.example.raspisnoypoker

import android.annotation.SuppressLint
import androidx.activity.ComponentActivity
import android.os.Bundle
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.view.View
import android.view.WindowManager

class MainActivity : ComponentActivity() {
    private lateinit var gameView: WebView

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)

        gameView = WebView(this)
        gameView.setBackgroundColor(android.graphics.Color.rgb(10, 18, 14))
        gameView.settings.javaScriptEnabled = true
        gameView.settings.domStorageEnabled = true
        gameView.settings.databaseEnabled = true
        gameView.settings.useWideViewPort = true
        gameView.settings.loadWithOverviewMode = true
        gameView.settings.javaScriptCanOpenWindowsAutomatically = true
        gameView.settings.mediaPlaybackRequiresUserGesture = false
        gameView.webViewClient = WebViewClient()
        gameView.webChromeClient = WebChromeClient()
        gameView.isFocusable = true
        gameView.isFocusableInTouchMode = true
        gameView.overScrollMode = View.OVER_SCROLL_NEVER
        setContentView(gameView)

        if (savedInstanceState != null) {
            gameView.restoreState(savedInstanceState)
        } else {
            gameView.loadUrl("https://mak0776.github.io/raspisnoy-poker/")
        }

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
        gameView.destroy()
        super.onDestroy()
    }
}
