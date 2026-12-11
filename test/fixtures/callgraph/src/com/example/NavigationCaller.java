package com.example;

public class NavigationCaller {
  void go() {
    NavigationFixture zero = new NavigationFixture();
    NavigationFixture one = new NavigationFixture(1);
    Runnable ref = one::run;
  }
}