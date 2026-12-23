<?php
namespace App\Contracts;

interface SalesRepository
{
    public function totalSince($date): float;

    public function customers();
}
