package com.margin.companion;

import android.graphics.*;
import android.graphics.drawable.GradientDrawable;
import android.view.*;
import android.widget.TextView;

// Exists only during an explicitly enabled local MediaProjection session.
final class ReadingBubble {
    private final WindowManager wm;
    private final WindowManager.LayoutParams params;
    private final TextView button;
    private float startX,startY;
    private int x,y;
    private boolean moving;
    ReadingBubble(CaptureService service) {
        wm=service.getSystemService(WindowManager.class);
        float density=service.getResources().getDisplayMetrics().density;
        int size=Math.round(48*density);
        params=new WindowManager.LayoutParams(size,size,WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE|WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT);
        params.gravity=Gravity.TOP|Gravity.LEFT;
        params.x=Math.max(0,service.getResources().getDisplayMetrics().widthPixels-size);
        params.y=Math.round(170*density);
        button=new TextView(service);
        button.setGravity(Gravity.CENTER);
        button.setText("M");
        button.setTextSize(23);
        button.setTextColor(0xfffffbef);
        button.setTypeface(Typeface.SERIF,Typeface.BOLD_ITALIC);
        button.setContentDescription("截取课本并预览");
        GradientDrawable bg=new GradientDrawable();
        bg.setColor(0xee206258);
        bg.setShape(GradientDrawable.OVAL);
        button.setBackground(bg);
        button.setOnClickListener(v->{
            button.setVisibility(View.INVISIBLE);
            service.capturePage(true);
        });
        button.setOnTouchListener((v,event)->{
            switch(event.getActionMasked()){
                case MotionEvent.ACTION_DOWN:
                    startX=event.getRawX(); startY=event.getRawY(); x=params.x; y=params.y;
                    moving=false; break;
                case MotionEvent.ACTION_MOVE:
                    int dx=Math.round(event.getRawX()-startX),dy=Math.round(event.getRawY()-startY);
                    if(Math.abs(dx)+Math.abs(dy)>8*density)moving=true;
                    if(moving){
                        params.x=Math.max(0,Math.min(service.getResources().getDisplayMetrics().widthPixels-size,x+dx));
                        params.y=Math.max(0,Math.min(service.getResources().getDisplayMetrics().heightPixels-size,y+dy));
                        wm.updateViewLayout(button,params);
                    }
                    break;
                case MotionEvent.ACTION_UP: if(!moving)v.performClick();break;
            }
            return true;
        });
        wm.addView(button,params);
    }
    void show() { button.setVisibility(View.VISIBLE); }
    void remove() { if(button.isAttachedToWindow())wm.removeViewImmediate(button); }
}
